using System;
using System.Diagnostics;
using System.IO;
using System.Linq;
using System.Runtime.Serialization;
using System.Runtime.Serialization.Json;
using System.Text.RegularExpressions;

// The launcher and installer validate the same portable package layout.
internal static partial class DeskUpdater {
    const string HostName = "TradingDesk.exe";
    const string Helper = @"Bundle\Updater\TradingDesk.Update.exe";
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

    internal static void CheckPath(DirectoryInfo dir) {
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

    internal static Version CheckPackage(string path, bool installed, out string commit, bool legacyBackup = false) {
        var dir = new DirectoryInfo(path);
        CheckPath(dir);
        Require(dir.Parent != null && !Paths.Equals(dir.Name, "Downloads"), 13);
        foreach (Environment.SpecialFolder f in Enum.GetValues(typeof(Environment.SpecialFolder)))
            Require(!Paths.Equals(dir.FullName, Environment.GetFolderPath(f)), 13);
        CheckFiles(dir, true, installed);
        foreach (var item in Required) {
            if (legacyBackup && item == Helper) continue;
            Require(new FileInfo(Path.Combine(path, item)).Length > 0, 12);
        }
        commit = File.ReadAllText(Path.Combine(path, "build-commit.txt")).Trim();
        Require(CommitPattern.IsMatch(commit), 12);
        using (var input = File.OpenRead(Path.Combine(path, "releases.json"))) {
            string v = Json<Notice>(input).version;
            Require(VersionPattern.IsMatch(v) && FileVersionInfo.GetVersionInfo(Path.Combine(path, HostName)).ProductVersion == v, 12);
            return Version.Parse(v);
        }
    }
}
