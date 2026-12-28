// Installed outside the versioned app tree. Never search Downloads for executables.
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.Linq;
using System.Runtime.InteropServices;
using System.Text.RegularExpressions;
using System.Threading;
using System.Windows.Forms;

internal static partial class DeskLauncher {
#if FIXTURE
    static readonly string Home = Environment.GetEnvironmentVariable("DESK_LAUNCHER_HOME");
#else
    static readonly string Home = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),
        "KisAiTrading", "Desktop", "Launcher");
#endif
    static readonly string Registration = Path.Combine(Home,"current.txt");
    static readonly StringComparer Paths = StringComparer.OrdinalIgnoreCase;
    const string App = "TradingDesk.exe";
#if FIXTURE
    static readonly string UpdateLock = @"Local\KisAiTrading.TestUpdate." + Directory.GetParent(Home).Name;
    static readonly string LaunchLock = @"Local\KisAiTrading.TestLaunch." + Directory.GetParent(Home).Name;
#else
    const string UpdateLock = @"Local\KisAiTrading.DesktopUpdate";
    const string LaunchLock = @"Local\KisAiTrading.DesktopLaunch";
#endif

    internal sealed class Installation {
        internal string Root;
        internal Version Version;
        internal string Commit;
    }

    static Installation Inspect(string root, bool backup) {
        if (!Regex.IsMatch(root, @"\A[A-Za-z]:\\") || root.IndexOfAny(new char[] {'\n','\r'}) >= 0)
            throw new InvalidDataException();
        var dir = new DirectoryInfo(root);
        if (!backup) {
            for (var node = dir; node != null; node = node.Parent)
                if (Regex.IsMatch(node.Name, @"^(?:\.?TradingDesk-(?:backup|update|preflight|stage)(?:-|$))",RegexOptions.IgnoreCase))
                    throw new InvalidDataException();
        }
        string commit;
        var version = DeskUpdater.CheckPackage(dir.FullName,true,out commit,backup);
#if !FIXTURE
        if (!backup && FileVersionInfo.GetVersionInfo(Path.Combine(dir.FullName,App)).ProductName != "KIS AI Trading")
            throw new InvalidDataException();
#endif
        return new Installation {Root=dir.FullName,Version=version,Commit=commit};
    }

    static Installation Registered() {
        return Inspect(File.ReadAllText(Registration),false);
    }

    static void Register(Installation app) {
        DeskUpdater.CheckPath(Directory.CreateDirectory(Home));
        var temp = Path.Combine(Home,Guid.NewGuid().ToString("N")+".tmp");
        File.WriteAllText(temp, app.Root);
        if (File.Exists(Registration)) File.Replace(temp,Registration,null);
        else File.Move(temp,Registration);
    }

    static IEnumerable<Installation> Backups(Installation app) {
        var parent=Directory.GetParent(app.Root);
        foreach (var folder in parent.EnumerateDirectories("TradingDesk-backup-v*")) {
            var id=Regex.Match(folder.Name,@"\ATradingDesk-backup-v([0-9]+\.[0-9]+\.[0-9]+)-[a-fA-F0-9]{7,32}\z");
            if (!id.Success) continue;
            Installation previous;
            try { previous=Inspect(folder.FullName,true); }
            catch (Exception) { continue; } // Incomplete directories are never offered.
            if (id.Groups[1].Value==previous.Version.ToString()) yield return previous;
        }
    }

    [DllImport("user32.dll")] static extern bool SetForegroundWindow(IntPtr window);
    [DllImport("user32.dll")] static extern bool IsIconic(IntPtr window);
    [DllImport("user32.dll")] static extern bool ShowWindowAsync(IntPtr window, int action);

    static bool Enter(Mutex gate) {
        try { return gate.WaitOne(0); } catch (AbandonedMutexException) {return true;}
    }

    // Serialize desktop double clicks and avoid waking the old app during the directory swap.
    static bool Launch() {
        using (var gate=new Mutex(false,LaunchLock))
        using (var update=new Mutex(false,UpdateLock)) {
            if (!Enter(gate)) return true;
            try {
                if (!Enter(update)) return false;
                try {
                    var exe=Path.Combine(Registered().Root,App);
                    foreach (var app in Process.GetProcessesByName("TradingDesk")) {
                        using (app) {
                            try {
                                if (!Paths.Equals(app.MainModule.FileName,exe)) continue;
                                var window=app.MainWindowHandle;
                                if (window!=IntPtr.Zero) {
                                    if (IsIconic(window)) ShowWindowAsync(window,9);
                                    SetForegroundWindow(window);
                                }
                                return true;
                            } catch (InvalidOperationException) { if (!app.HasExited) throw; }
                        }
                    }
                    using (var child=Process.Start(new ProcessStartInfo(exe){
                        WorkingDirectory=Path.GetDirectoryName(exe),UseShellExecute=false
                    })) {
                        if (child.WaitForExit(600)) throw new InvalidOperationException();
                    }
                    return true;
                } finally {update.ReleaseMutex();}
            } finally {gate.ReleaseMutex();}
        }
    }

    [STAThread]
    static int Main(string[] args) {
        try {
#if !FIXTURE
            Application.EnableVisualStyles();
            Application.SetCompatibleTextRenderingDefault(false);
            if (args.Length==2 && args[0]=="--install") {
                Install(Inspect(args[1],false));
                return 0;
            }
            if (args.Length==1 && args[0]=="--manage") { Manage(); return 0; }
            if (args.Length==0 && !Paths.Equals(Application.StartupPath,Home)) {
                var bundle = Directory.GetParent(Application.StartupPath);
                if (bundle==null || bundle.Name!="Bundle" || bundle.Parent==null) return 2;
                var target=Inspect(bundle.Parent.FullName,false);
                if (MessageBox.Show("이 앱을 바탕 화면과 시작 메뉴에 등록할까요?\n\n"+target.Root,
                    "KIS AI Trading 실행기",MessageBoxButtons.OKCancel)!=DialogResult.OK) return 0;
                try { Install(target); }
                catch (Exception) {
                    MessageBox.Show("바로가기를 등록하지 못했습니다. 같은 이름의 바로가기와 쓰기 권한을 확인하세요.",ManageTitle);
                    return 1;
                }
                Manage();
                return 0;
            }
#endif
            if (args.Length==2 && args[0]=="--register") Register(Inspect(args[1],false));
            else if (args.Length==0) {
                if (!Launch()) {
#if !FIXTURE
                    MessageBox.Show("앱 업데이트가 진행 중입니다. 교체가 끝나면 다시 실행하세요.","KIS AI Trading");
#endif
                    return 3;
                }
            } else if (args.Length!=1 || args[0]!="--check") return 2;
#if FIXTURE
            var current=Registered();
            File.WriteAllText(Environment.GetEnvironmentVariable("DESK_LAUNCHER_RESULT"),
                current.Version+"|"+current.Root+"|"+Backups(current).Count());
#else
            if (args.Length==1) Registered();
#endif
            return 0;
        } catch (Exception) {
#if !FIXTURE
            if (args.Length==0) Manage();
            else if (args[0]=="--manage") MessageBox.Show("실행기 관리 화면을 열 수 없습니다.","KIS AI Trading");
#endif
            return 1;
        }
    }
}
