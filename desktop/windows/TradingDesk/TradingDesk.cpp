// TradingDesk.cpp : Defines the entry point for the application.
//

#include "pch.h"
#include "TradingDesk.h"

#include "AutolinkedNativeModules.g.h"

#include "NativeModules.h"
#include "DesktopIdentity.h"
#include <DesktopWindowBridge.h>
#include <MddBootstrap.h>
#include <WindowsAppSDK-VersionInfo.h>
#include <algorithm>
#include <commctrl.h>
#include <memory>
#include <shlobj.h>
#include <string>
#pragma comment(lib, "comctl32.lib")
#pragma comment(lib, "uuid.lib") // FOLDERID_LocalAppData

// No URLs, executable paths or shell commands are accepted from JavaScript.
REACT_MODULE(TradingDeskUpdater)
struct TradingDeskUpdater {
  winrt::handle process;

  REACT_SYNC_METHOD(isRunning)
  bool isRunning() noexcept {
    // The helper only completes a successful update after this app has exited.
    return process && WaitForSingleObject(process.get(), 0) == WAIT_TIMEOUT;
  }

  REACT_SYNC_METHOD(exitCode)
  double exitCode() noexcept {
    DWORD code{};
    if (!process || WaitForSingleObject(process.get(), 0) != WAIT_OBJECT_0 ||
        !GetExitCodeProcess(process.get(), &code)) return -1;
    return static_cast<double>(code);
  }

  REACT_SYNC_METHOD(launch)
  bool launch(std::string version, std::string commit) noexcept {
    try {
      if (isRunning() || version.empty() || version.size() > 32 || version.find_first_not_of("0123456789.") != std::string::npos ||
          commit.size() != 40 || commit.find_first_not_of("0123456789abcdef") != std::string::npos) return false;
      wchar_t folder[MAX_PATH]{}, system[MAX_PATH]{};
      const auto pathLength = GetModuleFileNameW(nullptr, folder, MAX_PATH);
      const auto systemLength = GetSystemDirectoryW(system, MAX_PATH);
      if (!pathLength || pathLength >= MAX_PATH || !systemLength || systemLength >= MAX_PATH ||
          FAILED(PathCchRemoveFileSpec(folder, MAX_PATH))) return false;
      std::wstring helper(folder);
      for (const auto dir : {L"\\Bundle", L"\\Updater"}) {
        helper += dir;
        const auto flags = GetFileAttributesW(helper.c_str());
        if (flags == INVALID_FILE_ATTRIBUTES || !(flags & FILE_ATTRIBUTE_DIRECTORY) ||
            (flags & FILE_ATTRIBUTE_REPARSE_POINT)) return false;
      }
      helper += L"\\TradingDesk.Update.exe";
      const auto attributes = GetFileAttributesW(helper.c_str());
      if (attributes == INVALID_FILE_ATTRIBUTES || (attributes & (FILE_ATTRIBUTE_DIRECTORY | FILE_ATTRIBUTE_REPARSE_POINT))) return false;
      std::wstring command = L"\"" + helper + L"\" " + std::to_wstring(GetCurrentProcessId()) +
        L" " + std::wstring(version.begin(), version.end()) + L" " + std::wstring(commit.begin(), commit.end());
      STARTUPINFOW startup{};
      startup.cb = sizeof(startup);
      startup.dwFlags = STARTF_USESHOWWINDOW;
      startup.wShowWindow = SW_HIDE;
      PROCESS_INFORMATION child{};
      if (!CreateProcessW(helper.c_str(), command.data(), nullptr, nullptr, FALSE, CREATE_NO_WINDOW,
                          nullptr, system, &startup, &child)) return false;
      CloseHandle(child.hThread);
      process = winrt::handle{child.hProcess};
      return true;
    } catch (...) {
      return false;
    }
  }
};

// RN Windows can keep reporting the initial outer window pixels after
// resizing. Query this app's HWND and notify JS when moving between monitors.
REACT_MODULE(TradingDeskWindow)
struct TradingDeskWindow {
  HWND window{};
  winrt::Microsoft::ReactNative::ReactNotificationSubscriptionRevoker subscription;

  REACT_EVENT(onDpiChanged, L"TradingDeskDpiChanged")
  std::function<void(double)> onDpiChanged;

  REACT_INIT(initialize)
  void initialize(winrt::Microsoft::ReactNative::ReactContext const &context) noexcept {
    using namespace winrt::Microsoft::ReactNative;
    window = reinterpret_cast<HWND>(ReactCoreInjection::GetTopLevelWindowId(context.Properties().Handle()));
    subscription = ReactNotificationSubscriptionRevoker{SubscribeToWindowMessage(
      context.Notifications(), WM_DPICHANGED,
      [notify = onDpiChanged](HWND, const DesktopWindowMessage &message) noexcept {
        if (notify) notify(static_cast<double>(LOWORD(message.WParam)));
      }).Handle()};
  }

  REACT_SYNC_METHOD(dpi)
  double dpi() noexcept { return static_cast<double>(GetDpiForWindow(window)); }
};

namespace {
// WebView2 otherwise writes a mutable profile next to the portable EXE, locking its install folder.
void configureWebViewProfile() {
  constexpr auto key = L"WEBVIEW2_USER_DATA_FOLDER";
  if (GetEnvironmentVariableW(key, nullptr, 0)) return;
  PWSTR path{};
  const auto result = SHGetKnownFolderPath(FOLDERID_LocalAppData, KF_FLAG_DEFAULT, nullptr, &path);
  const std::unique_ptr<wchar_t, decltype(&CoTaskMemFree)> local(path, &CoTaskMemFree);
  if (SUCCEEDED(result) && local) {
    const auto profile = std::wstring(local.get()) + L"\\KisAiTrading\\Desktop\\WebView2";
    SetEnvironmentVariableW(key, profile.c_str());
  }
}

RECT monitorWorkArea(HWND window) {
  MONITORINFO monitor{sizeof(MONITORINFO)};
  if (GetMonitorInfoW(MonitorFromWindow(window, MONITOR_DEFAULTTONEAREST), &monitor))
    return monitor.rcWork;
  RECT area{};
  SystemParametersInfoW(SPI_GETWORKAREA, 0, &area, 0);
  return area;
}

SIZE fitToMonitor(HWND window, LONG widthDip, LONG heightDip, const RECT &area) {
  const auto dpi = GetDpiForWindow(window);
  return {std::min<LONG>(MulDiv(widthDip, dpi ? dpi : 96, 96), area.right - area.left),
          std::min<LONG>(MulDiv(heightDip, dpi ? dpi : 96, 96), area.bottom - area.top)};
}

LRESULT CALLBACK windowLimits(HWND window, UINT message, WPARAM wParam, LPARAM lParam,
                              UINT_PTR id, DWORD_PTR data) {
  if (message == WM_DPICHANGED && data) {
    const auto &notifications = *reinterpret_cast<const winrt::Microsoft::ReactNative::ReactNotificationService *>(data);
    winrt::Microsoft::ReactNative::ForwardWindowMessage(notifications, window, message, wParam, 0);
  }
  if (message == WM_GETMINMAXINFO) {
    const auto result = DefSubclassProc(window, message, wParam, lParam);
    auto &track = reinterpret_cast<MINMAXINFO *>(lParam)->ptMinTrackSize;
    const auto size = fitToMonitor(window, 1024, 680, monitorWorkArea(window));
    track.x = std::max(track.x, size.cx);
    track.y = std::max(track.y, size.cy);
    return result;
  }
  if (message == WM_NCDESTROY) RemoveWindowSubclass(window, windowLimits, id);
  return DefSubclassProc(window, message, wParam, lParam);
}
}

// A PackageProvider containing any turbo modules you define within this app project
struct CompReactPackageProvider
    : winrt::implements<CompReactPackageProvider, winrt::Microsoft::ReactNative::IReactPackageProvider> {
 public: // IReactPackageProvider
  void CreatePackage(winrt::Microsoft::ReactNative::IReactPackageBuilder const &packageBuilder) noexcept {
    AddAttributedModules(packageBuilder, true);
  }
};

// The entry point of the Win32 application
_Use_decl_annotations_ int CALLBACK WinMain(HINSTANCE instance, HINSTANCE, PSTR /* commandLine */, int showCmd) {
  // Initialize WinRT
  winrt::init_apartment(winrt::apartment_type::single_threaded);
  configureWebViewProfile();

  UINT32 packageNameLength{};
  const bool unpackaged = GetCurrentPackageFullName(&packageNameLength, nullptr) == APPMODEL_ERROR_NO_PACKAGE;
  if (unpackaged) {
    const PACKAGE_VERSION minimumVersion{WINDOWSAPPSDK_RUNTIME_VERSION_UINT64};
    const HRESULT result = MddBootstrapInitialize2(
        WINDOWSAPPSDK_RELEASE_MAJORMINOR, WINDOWSAPPSDK_RELEASE_VERSION_TAG_W,
        minimumVersion, MddBootstrapInitializeOptions_None);
    if (FAILED(result)) {
      wchar_t message[160];
      swprintf_s(message, L"Windows App Runtime 1.8 x64 is required (HRESULT 0x%08X).", static_cast<unsigned>(result));
      MessageBoxW(nullptr, message, L"Trading Desk", MB_OK | MB_ICONERROR);
      return static_cast<int>(result);
    }
  }

  // Enable per monitor DPI scaling
  SetProcessDpiAwarenessContext(DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2);

  // Find the path hosting the app exe file
  WCHAR appDirectory[MAX_PATH];
  GetModuleFileNameW(NULL, appDirectory, MAX_PATH);
  PathCchRemoveFileSpec(appDirectory, MAX_PATH);

  // Create a ReactNativeWin32App with the ReactNativeAppBuilder
  auto reactNativeWin32App{winrt::Microsoft::ReactNative::ReactNativeAppBuilder().Build()};

  // Configure the initial InstanceSettings for the app's ReactNativeHost
  auto settings{reactNativeWin32App.ReactNativeHost().InstanceSettings()};
  // Register any autolinked native modules
  RegisterAutolinkedNativeModulePackages(settings.PackageProviders());
  // Register any native modules defined within this app project
  settings.PackageProviders().Append(winrt::make<CompReactPackageProvider>());

#if BUNDLE
  // Load the JS bundle from a file (not Metro):
  // Set the path (on disk) where the .bundle file is located
  settings.BundleRootPath(std::wstring(L"file://").append(appDirectory).append(L"\\Bundle\\").c_str());
  // Set the name of the bundle file (without the .bundle extension)
  settings.JavaScriptBundleFile(L"index.windows");
  // Disable hot reload
  settings.UseFastRefresh(false);
#else
  // Load the JS bundle from Metro
  settings.JavaScriptBundleFile(L"index");
  // Enable hot reload
  settings.UseFastRefresh(true);
#endif
#if _DEBUG
  // For Debug builds
  // Enable Direct Debugging of JS
  settings.UseDirectDebugger(true);
  // Enable the Developer Menu
  settings.UseDeveloperSupport(true);
#else
  // For Release builds:
  // Disable Direct Debugging of JS
  settings.UseDirectDebugger(false);
  // Disable the Developer Menu
  settings.UseDeveloperSupport(false);
#endif

  // Get the AppWindow so we can configure its initial title and size
  auto appWindow{reactNativeWin32App.AppWindow()};
  appWindow.Title(L"Trading Desk");
  const HWND window = winrt::Microsoft::UI::GetWindowFromWindowId(appWindow.Id());
  // Request both frame sizes from the embedded application icon for the title bar and task switcher.
  const UINT dpi = GetDpiForWindow(window);
  const auto loadWindowIcon = [instance, dpi](int metric) {
    const int size = GetSystemMetricsForDpi(metric, dpi ? dpi : 96);
    return static_cast<HICON>(LoadImageW(instance, MAKEINTRESOURCEW(IDI_ICON1), IMAGE_ICON, size, size, 0));
  };
  const HICON smallIcon = loadWindowIcon(SM_CXSMICON);
  const HICON largeIcon = loadWindowIcon(SM_CXICON);
  if (smallIcon) SendMessageW(window, WM_SETICON, ICON_SMALL, reinterpret_cast<LPARAM>(smallIcon));
  if (largeIcon) SendMessageW(window, WM_SETICON, ICON_BIG, reinterpret_cast<LPARAM>(largeIcon));
  const winrt::Microsoft::ReactNative::ReactNotificationService notifications{settings.Notifications()};
  SetWindowSubclass(window, windowLimits, 1, reinterpret_cast<DWORD_PTR>(&notifications));
  const RECT area = monitorWorkArea(window);
  const auto initial = fitToMonitor(window, 1440, 900, area);
  appWindow.MoveAndResize({area.left + (area.right - area.left - initial.cx) / 2,
                           area.top + (area.bottom - area.top - initial.cy) / 2,
                           initial.cx, initial.cy});

  // Get the ReactViewOptions so we can set the initial RN component to load
  auto viewOptions{reactNativeWin32App.ReactViewOptions()};
  viewOptions.ComponentName(L"TradingDesk");

  // Start the app
  reactNativeWin32App.Start();
  if (smallIcon) DestroyIcon(smallIcon);
  if (largeIcon) DestroyIcon(largeIcon);
  if (unpackaged) MddBootstrapShutdown();
  return 0;
}
