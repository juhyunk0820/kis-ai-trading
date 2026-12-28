// Built for the inbox .NET Framework on Windows. No shell, elevation or
// execution-policy changes. Only a PID, a release version and a commit cross
// the React Native boundary. Paths come from the running app itself.
using System;
using System.Diagnostics;
using System.IO;
using System.IO.Compression;
using System.Linq;
using System.Net;
using System.Net.Http;
using System.Reflection;
using System.Runtime.Serialization;
using System.Runtime.Serialization.Json;
using System.Security.Cryptography;
using System.Text.RegularExpressions;
using System.Threading;
using System.Windows.Forms;

internal static class DeskUpdater {
    const string HostName = "TradingDesk.exe";
    const string Helper = @"Bundle\Updater\TradingDesk.Update.exe";
    const long MaxZip = 256L << 20;
    static readonly string Self = Assembly.GetExecutingAssembly().Location;
    static readonly StringComparer Paths = StringComparer.OrdinalIgnoreCase;
    static readonly Regex VersionPattern = new Regex(@"\A(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\z");
    static readonly Regex CommitPattern = new Regex(@"\A[0-9a-f]{40}\z");
    static readonly string[] Required = { HostName, "TradingDesk.pri", "Microsoft.ReactNative.dll",
        @"Bundle\index.windows.bundle", "Update-TradingDesk.ps1", "build-commit.txt", "releases.json", Helper };

    // Exit codes match desktop/src/update-monitor.ts.
    sealed class Failure : Exception {
        internal readonly int Code;
        internal Failure(int code) { Code = code; }
    }
    static void Require(bool pass, int code) { if (!pass) throw new Failure(code); }

    static string Hash(Stream stream) {
        using (var sha = SHA256.Create()) {
            return BitConverter.ToString(sha.ComputeHash(stream)).Replace("-", "").ToLowerInvariant();
        }
    }

    static void CheckPath(DirectoryInfo dir) {
        Require(Regex.IsMatch(dir.FullName, @"\A[A-Za-z]:\\"), 13);
        for (var p = dir; p != null; p = p.Parent)
            Require(p.Exists && (p.Attributes & FileAttributes.ReparsePoint) == 0, 13);
    }

    static void CheckFiles(DirectoryInfo dir, bool root, bool installed) {
        foreach (var entry in dir.EnumerateFileSystemInfos()) {
            Require((entry.Attributes & FileAttributes.ReparsePoint) == 0, 13);
            var folder = entry as DirectoryInfo;
            if (folder != null) {
                // An old Win32 WebView2 profile is opaque. Leave it inside the
                // intact backup. Never walk, copy, delete or accept it from a ZIP.
                if (root && installed && folder.Name == "TradingDesk.exe.WebView2") continue;
                Require(!root || folder.Name == "Bundle", 13);
                CheckFiles(folder, false, false);
            } else if (root) {
                Require(Required.Contains(entry.Name) ||
                    Regex.IsMatch(entry.Name, @"\A[\w.-]+\.(dll|pri|winmd)\z",RegexOptions.IgnoreCase),13);
            }
        }
    }

    [DataContract]
    sealed class Notice { [DataMember] public string version {get;set;} }
    static T Json<T>(Stream input) {
        return (T)new DataContractJsonSerializer(typeof(T)).ReadObject(input);
    }

    static Version CheckPackage(string path, bool installed, out string commit) {
        var dir = new DirectoryInfo(path);
        CheckPath(dir);
        Require(dir.Parent != null && !Paths.Equals(dir.Name, "Downloads"), 13);
        foreach (Environment.SpecialFolder f in Enum.GetValues(typeof(Environment.SpecialFolder)))
            Require(!Paths.Equals(dir.FullName, Environment.GetFolderPath(f)), 13);
        CheckFiles(dir, true, installed);
        foreach (var item in Required) Require(new FileInfo(Path.Combine(path, item)).Length > 0, 12);
        commit = File.ReadAllText(Path.Combine(path, "build-commit.txt")).Trim();
        Require(CommitPattern.IsMatch(commit), 12);
        using (var input = File.OpenRead(Path.Combine(path, "releases.json"))) {
            string v = Json<Notice>(input).version;
            Require(VersionPattern.IsMatch(v) && FileVersionInfo.GetVersionInfo(Path.Combine(path, HostName)).ProductVersion == v, 12);
            return Version.Parse(v);
        }
    }

    // Both the release manifest and its digest come from the official GitHub
    // repository. Only the fixed asset below is ever requested.
#if !FIXTURE
    const string ReleaseUrl = "https://api.github.com/repos/juhyunk0820/kis-ai-trading/releases/tags/desktop-latest";
    const string DownloadUrl = "https://github.com/juhyunk0820/kis-ai-trading/releases/download/desktop-latest/TradingDesk-Windows-x64.zip";
    [DataContract]
    sealed class Release {
        [DataMember(IsRequired=true)] public bool draft {get;set;}
        [DataMember(IsRequired=true)] public bool prerelease {get;set;}
        [DataMember] public string tag_name {get;set;}
        [DataMember] public string body {get;set;}
        [DataMember] public Asset[] assets {get;set;}
    }
    [DataContract]
    sealed class Asset {
        [DataMember] public string name {get;set;}
        [DataMember] public string browser_download_url {get;set;}
        [DataMember] public string digest {get;set;}
        [DataMember] public string state {get;set;}
        [DataMember] public long size {get;set;}
    }

    static byte[] Download(HttpClient http, string url) {
        using (var response = http.GetAsync(url).GetAwaiter().GetResult()) {
            response.EnsureSuccessStatusCode();
            var final = response.RequestMessage.RequestUri;
            Require(final.Scheme == Uri.UriSchemeHttps &&
                (final.AbsoluteUri == url || (url == DownloadUrl && final.Host == "release-assets.githubusercontent.com")), 10);
            return response.Content.ReadAsByteArrayAsync().GetAwaiter().GetResult();
        }
    }
#endif

    static void Fetch(string version, string commit, string stage) {
        byte[] bytes;
        string digest;
#if FIXTURE
        bytes = File.ReadAllBytes(Environment.GetEnvironmentVariable("DESK_TEST_ZIP"));
        digest = Environment.GetEnvironmentVariable("DESK_TEST_SHA256");
#else
        ServicePointManager.SecurityProtocol = SecurityProtocolType.Tls12;
        using (var client = new HttpClient()) {
            client.DefaultRequestHeaders.UserAgent.ParseAdd("KIS-AI-Trading-Update/1");
            client.Timeout = TimeSpan.FromSeconds(240);
            client.MaxResponseContentBufferSize = MaxZip;
            var release = Json<Release>(new MemoryStream(Download(client, ReleaseUrl)));
            Require(!release.draft && !release.prerelease && release.tag_name == "desktop-latest" &&
                release.body.StartsWith("v"+version+" main "+commit+" ", StringComparison.Ordinal) &&
                release.assets.Length == 1, 10);
            var a = release.assets[0];
            Require(a.name == "TradingDesk-Windows-x64.zip" && a.browser_download_url == DownloadUrl &&
                a.state == "uploaded" && a.size > 0 && a.size <= MaxZip &&
                Regex.IsMatch(a.digest, @"\Asha256:[a-f0-9]{64}\z"),10);
            digest = a.digest.Substring(7);
            bytes = Download(client, DownloadUrl);
            Require(bytes.LongLength == a.size,12);
        }
#endif
        using (var source = new MemoryStream(bytes, false)) {
            Require(bytes.LongLength <= MaxZip && Hash(source) == digest,12);
            source.Position = 0;
            using (var zip = new ZipArchive(source,ZipArchiveMode.Read)) {
                long size = 0;
                Require(zip.Entries.Count <= 5000,12);
                foreach (var entry in zip.Entries) {
                    string name = entry.FullName.Replace('/','\\');
                    Require(entry.Length <= (512L<<20) - size && name.Length > 0 &&
                        !Regex.IsMatch(name, @"(^\\|[<>:""|?*\x00-\x1f]|\\\\|(^|\\)[^\\]*[. ](\\|$)|(^|\\)(con|prn|aux|nul|com[0-9]|lpt[0-9])(\.|\\|$))",RegexOptions.IgnoreCase),12);
                    size += entry.Length;
                    string path = Path.GetFullPath(Path.Combine(stage,name));
                    Require(path.StartsWith(stage+"\\",StringComparison.OrdinalIgnoreCase),12);
                    if (name.EndsWith("\\")) continue;
                    Directory.CreateDirectory(Path.GetDirectoryName(path));
                    using (var stream = entry.Open())
                    using (var file = new FileStream(path,FileMode.CreateNew,FileAccess.Write,FileShare.None)) {
                        var buffer = new byte[65536];
                        int n;
                        while ((n = stream.Read(buffer,0,buffer.Length)) != 0) {
                            Require(file.Length + n <= entry.Length,12);
                            file.Write(buffer,0,n);
                        }
                        Require(file.Length == entry.Length,12);
                    }
                }
            }
        }
    }

    static bool StartApp(string root) {
        using (var app = Process.Start(new ProcessStartInfo(Path.Combine(root, HostName)) {
            WorkingDirectory = root, UseShellExecute = false
        })) return !app.WaitForExit(5000);
    }

    static void MoveFolder(string from, string to) {
        for (int i=0;;i++) {
            try { Directory.Move(from, to); return; }
            catch (IOException) { if (i>=35 || Directory.Exists(to)) throw; }
            catch (UnauthorizedAccessException) { if (i>=35) throw; }
            Thread.Sleep(250);
        }
    }

    static int Swap(string root, string stage, string backup) {
        bool saved=false, placed=false;
        try {
            MoveFolder(root,backup);
            saved=true;
            MoveFolder(stage,root);
            placed=true;
            if (StartApp(root)) return 0;
        } catch (Exception) { /* Retain both directories until a usable app has restarted. */ }
        try {
            if (placed) MoveFolder(root,stage);
            if (saved) MoveFolder(backup,root);
            if (!StartApp(root)) return 17;
            return saved ? 16 : (Directory.Exists(Path.Combine(root,"TradingDesk.exe.WebView2")) ? 19 : 15);
        } catch (Exception) { return 17; }
    }

    static int UniqueInstances(string exe) {
        int matches=0;
        foreach (var process in Process.GetProcessesByName("TradingDesk")) {
            using (process) {
                try { if (Paths.Equals(process.MainModule.FileName,exe)) matches++; }
                catch (InvalidOperationException) { /* process exited */ }
                catch (System.ComponentModel.Win32Exception) { if (!process.HasExited) throw new Failure(14); }
            }
        }
        return matches;
    }

    static int Install(Process app, Process launcher, string root, string version, string sha) {
        string parent=Directory.GetParent(root).FullName;
        string id=Guid.NewGuid().ToString("N");
        string stage=Path.Combine(parent,".TradingDesk-update-"+id);
        string exe=Path.Combine(root, HostName);
        string previous;
        var current=CheckPackage(root,true,out previous);
        Require(current < Version.Parse(version),20);
        string backup=Path.Combine(parent,"TradingDesk-backup-v"+current+"-"+id.Substring(0,8));
        Require(!Directory.Exists(backup) && !Directory.Exists(stage),15);
        Directory.CreateDirectory(stage);
        int result=15;
        try {
            try {
                Fetch(version,sha,stage);
                string next;
                Require(CheckPackage(stage,false,out next).ToString()==version && next==sha,12);
            } catch (Failure) { throw; }
              catch (HttpRequestException) { return 11; }
              catch (OperationCanceledException) { return 11; }
              catch (InvalidDataException) { return 12; }
              catch (SerializationException) { return 12; }
              catch (FileNotFoundException) { return 12; }
            string last;
            Require(CheckPackage(root,true,out last)==current && last==previous,13);
            Require(!app.HasExited && UniqueInstances(exe)==1,14);
            app.Refresh();
            Require(app.CloseMainWindow() && app.WaitForExit(30000),14);
            // The launcher is part of the old install and must release its executable first.
            launcher.WaitForExit(5000);
            result=Swap(root,stage,backup);
#if !FIXTURE
            if (result!=0) {
                string message = result==17 ? "자동 복원을 완료하지 못했습니다. 설치 폴더와 이전 버전 백업을 확인하세요.\n"+backup :
                    result==16 ? "새 버전이 시작되지 않아 이전 앱을 복원했습니다." :
                    "기존 앱 폴더가 사용 중이어서 교체하지 못했습니다. 이전 앱을 다시 시작했습니다.";
                MessageBox.Show(message,"Trading Desk 업데이트",MessageBoxButtons.OK,MessageBoxIcon.Warning);
            }
#endif
            return result;
        } finally {
            // Only our staging tree can be discarded. Never remove a recovery copy.
            if (result!=17 && Directory.Exists(stage)) {
                try {
                    CheckPath(new DirectoryInfo(stage));
                    CheckFiles(new DirectoryInfo(stage),false,false);
                    Directory.Delete(stage,true);
                } catch (Exception) { /* leave locked or changed staging files in place */ }
            }
        }
    }

    // The original process lives under Bundle. Run a verified copy outside
    // that tree, and forward its status until the app accepts the close request.
    static int Launch(Process app, string root, string[] args) {
        Require(Paths.Equals(Self,Path.Combine(root,Helper)),18);
#if FIXTURE
        string dir=Path.Combine(Directory.GetParent(root).FullName,"runner");
#else
        string dir=Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),
            "KisAiTrading","Desktop","Updater");
#endif
        CheckPath(Directory.CreateDirectory(dir));
        Require(!dir.StartsWith(root+"\\",StringComparison.OrdinalIgnoreCase),18);
        string digest;
        using (var input=File.OpenRead(Self)) digest=Hash(input);
        string worker=Path.Combine(dir,digest+".exe");
        if (!File.Exists(worker)) File.Copy(Self,worker,false);
        Require((File.GetAttributes(worker)&FileAttributes.ReparsePoint)==0,18);
        using (var input=File.OpenRead(worker)) {
            Require(Hash(input)==digest,18);
            var info=new ProcessStartInfo(worker,String.Join(" ",args)+" "+Process.GetCurrentProcess().Id){
                WorkingDirectory=Environment.SystemDirectory,UseShellExecute=false,CreateNoWindow=true,
                WindowStyle=ProcessWindowStyle.Hidden
            };
            using (var child=Process.Start(info)) {
                while (!child.WaitForExit(100)) if (app.HasExited) return 0;
                return child.ExitCode;
            }
        }
    }

    static int Run(string[] args) {
        Require((args.Length==3 || args.Length==4) && Regex.IsMatch(args[0],@"\A[1-9][0-9]{0,9}\z") &&
            VersionPattern.IsMatch(args[1]) && CommitPattern.IsMatch(args[2]),18);
        using (var app=Process.GetProcessById(Int32.Parse(args[0]))) {
            string exe=app.MainModule.FileName;
            Require(!app.HasExited && app.SessionId==Process.GetCurrentProcess().SessionId &&
                Paths.Equals(Path.GetFileName(exe),HostName),14);
            string root=Path.GetDirectoryName(exe);
            CheckPath(new DirectoryInfo(root));
            if (args.Length==3) return Launch(app,root,args);
            using (var launcher=Process.GetProcessById(Int32.Parse(args[3])))
            using (var gate=new Mutex(false,@"Local\KisAiTrading.DesktopUpdate")) {
                Require(Paths.Equals(launcher.MainModule.FileName,Path.Combine(root,Helper)),18);
                try { Require(gate.WaitOne(0),14); } catch (AbandonedMutexException) {}
                try { return Install(app,launcher,root,args[1],args[2]); }
                finally { gate.ReleaseMutex(); }
            }
        }
    }

    [STAThread]
    static int Main(string[] args) {
        int code;
        try { code=Run(args); }
        catch (Failure failure) { code=failure.Code; }
        catch (UnauthorizedAccessException) { code=15; }
        catch (IOException) { code=15; }
        catch (Exception) { code=18; }
#if FIXTURE
        if (args.Length==4) File.WriteAllText(Environment.GetEnvironmentVariable("DESK_TEST_RESULT"),code.ToString());
#endif
        return code;
    }
}
