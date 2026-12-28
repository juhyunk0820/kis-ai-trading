#pragma once
// Native-only transport for the authentication surface. React Native's XHR
// implementation can follow a 307/308 before JS gets to inspect response.url.
#include <wincred.h>
#include <winhttp.h>
#include <winrt/Windows.System.Threading.h>
#include <string>
#include <memory>
#pragma comment(lib, "advapi32.lib")
#pragma comment(lib, "ole32.lib")
#pragma comment(lib, "winhttp.lib")

namespace desk_identity {
inline constexpr wchar_t target[] = L"KisAiTrading/Desktop/Owner/v1";
using HttpHandle = std::unique_ptr<void, decltype(&WinHttpCloseHandle)>;

inline std::string send(const std::string &base, const std::string &path, std::string &payload, const std::string &bearer) {
  const bool info = path == "/api/session-info";
  const bool manage = path == "/api/desktop-sessions" || path == "/api/desktop-login-id";
  if (!info && !manage && path != "/api/session" && path != "/api/demo-session" && path != "/api/logout" &&
      path != "/api/desktop-session" && path != "/api/desktop-logout") return {};
  if (base.empty() || base.size() > 320 || payload.size() > 16384 || bearer.size() > 128 ||
      bearer.find_first_not_of("abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789-_") != std::string::npos)
    return {};
  const bool tls = base.rfind("https://", 0) == 0;
  if (!tls && base.rfind("http://", 0) != 0) return {};
  if (base.find_first_not_of("abcdefghijklmnopqrstuvwxyz0123456789.-:[]", tls ? 8 : 7) != std::string::npos)
    return {};
  const std::wstring address{base.begin(),base.end()};
  URL_COMPONENTS parts{};
  parts.dwStructSize = sizeof(parts);
  parts.dwHostNameLength = static_cast<DWORD>(-1);
  if (!WinHttpCrackUrl(address.c_str(), 0, 0, &parts) || !parts.dwHostNameLength) return {};
  const std::wstring host(parts.lpszHostName,parts.dwHostNameLength);
  if (!tls && host != L"127.0.0.1" && host != L"localhost" && host != L"::1" && host != L"[::1]") return {};
  HttpHandle session(WinHttpOpen(L"KIS-AI-Trading",WINHTTP_ACCESS_TYPE_NO_PROXY,
    WINHTTP_NO_PROXY_NAME,WINHTTP_NO_PROXY_BYPASS,0),WinHttpCloseHandle);
  if (!session || !WinHttpSetTimeouts(session.get(),5000,6000,8000,12000)) return {};
  HttpHandle connection(WinHttpConnect(session.get(),host.c_str(),parts.nPort,0),WinHttpCloseHandle);
  if (!connection) return {};
  const std::wstring endpoint{path.begin(),path.end()};
  const bool get = info || (manage && payload.empty());
  HttpHandle request(WinHttpOpenRequest(connection.get(),get ? L"GET" : L"POST",endpoint.c_str(),nullptr,
    WINHTTP_NO_REFERER,WINHTTP_DEFAULT_ACCEPT_TYPES,tls ? WINHTTP_FLAG_SECURE : 0),WinHttpCloseHandle);
  DWORD off = WINHTTP_DISABLE_REDIRECTS | WINHTTP_DISABLE_COOKIES | WINHTTP_DISABLE_AUTHENTICATION;
  if (!request || !WinHttpSetOption(request.get(), WINHTTP_OPTION_DISABLE_FEATURE, &off, sizeof(off))) return {};
  std::wstring headers = L"Accept: application/json\r\nContent-Type: application/json\r\n";
  if (!bearer.empty()) headers += L"Authorization: Bearer " + std::wstring(bearer.begin(),bearer.end()) + L"\r\n";
  const auto size = static_cast<DWORD>(get ? 0 : payload.size());
  const auto sent = WinHttpSendRequest(request.get(),headers.c_str(),static_cast<DWORD>(headers.size()),
      size ? payload.data() : WINHTTP_NO_REQUEST_DATA,size,size,0);
  SecureZeroMemory(headers.data(),headers.size()*sizeof(wchar_t));
  if (!sent || !WinHttpReceiveResponse(request.get(),nullptr)) return {};
  DWORD status{}, length=sizeof(status);
  if (!WinHttpQueryHeaders(request.get(),WINHTTP_QUERY_STATUS_CODE|WINHTTP_QUERY_FLAG_NUMBER,
      WINHTTP_HEADER_NAME_BY_INDEX,&status,&length,WINHTTP_NO_HEADER_INDEX)) return {};
  std::string result = std::to_string(status) + "\n";
  if (status < 200 || status >= 300) return result;
  for (;;) {
    char data[4096];
    DWORD n{};
    if (!WinHttpReadData(request.get(),data,sizeof(data),&n)) return {};
    if (!n) return result;
    if (result.size()+n > 256*1024) return {};
    result.append(data,n);
    SecureZeroMemory(data,n);
  }
}
}

// One generic credential for this Windows user on this machine. The profile
// stores a rotatable device secret, never the owner's password or API bearer.
REACT_MODULE(TradingDeskIdentity)
struct TradingDeskIdentity {
  REACT_SYNC_METHOD(newDeviceId)
  std::string newDeviceId() noexcept {
    try {
      GUID guid{};
      wchar_t text[39]{};
      if (FAILED(CoCreateGuid(&guid)) || StringFromGUID2(guid,text,39) != 39) return {};
      return winrt::to_string(winrt::hstring(text+1,36));
    } catch (...) { return {}; }
  }

  REACT_SYNC_METHOD(loadProfile)
  std::string loadProfile() noexcept {
    PCREDENTIALW entry{};
    if (!CredReadW(desk_identity::target,CRED_TYPE_GENERIC,0,&entry))
      return GetLastError() == ERROR_NOT_FOUND ? "" : "!";
    std::string value;
    try {
      if (entry->CredentialBlob && entry->CredentialBlobSize)
        value.assign(reinterpret_cast<const char *>(entry->CredentialBlob), entry->CredentialBlobSize);
    } catch (...) { value.clear(); }
    if (entry->CredentialBlob) SecureZeroMemory(entry->CredentialBlob,entry->CredentialBlobSize);
    CredFree(entry);
    return value;
  }

  REACT_SYNC_METHOD(saveProfile)
  bool saveProfile(std::string value) noexcept {
    if (value.empty() || value.size() > CRED_MAX_CREDENTIAL_BLOB_SIZE) return false;
    CREDENTIALW entry{};
    entry.Type = CRED_TYPE_GENERIC;
    entry.Persist = CRED_PERSIST_LOCAL_MACHINE;
    entry.TargetName = const_cast<wchar_t *>(desk_identity::target);
    entry.UserName = const_cast<wchar_t *>(L"TradingDesk");
    entry.CredentialBlob = reinterpret_cast<LPBYTE>(value.data());
    entry.CredentialBlobSize = static_cast<DWORD>(value.size());
    const auto saved = CredWriteW(&entry,0);
    SecureZeroMemory(value.data(),value.size());
    return saved != FALSE;
  }

  REACT_SYNC_METHOD(forgetProfile)
  bool forgetProfile() noexcept {
    return CredDeleteW(desk_identity::target,CRED_TYPE_GENERIC,0) || GetLastError()==ERROR_NOT_FOUND;
  }

  REACT_METHOD(exchange)
  void exchange(std::string base, std::string path, std::string payload, std::string token,
                winrt::Microsoft::ReactNative::ReactPromise<std::string> result) noexcept {
    try {
      winrt::Windows::System::Threading::ThreadPool::RunAsync(
        [base=std::move(base),path=std::move(path),payload=std::move(payload),token=std::move(token),result]
        (const winrt::Windows::Foundation::IAsyncAction &) mutable noexcept {
          try {
            const auto reply = desk_identity::send(base,path,payload,token);
            SecureZeroMemory(payload.data(),payload.size());
            SecureZeroMemory(token.data(),token.size());
            result.Resolve(reply);
          } catch (...) { result.Reject("desktop identity transport"); }
        });
    } catch (...) { result.Reject("desktop identity dispatch"); }
  }
};
