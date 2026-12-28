// Compiled only by Native-Update.Tests.ps1. A real window is needed for
// Process.CloseMainWindow; a hidden window alone cannot receive the close.
using System;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.Reflection;
using System.Runtime.InteropServices;
using System.Windows.Forms;

#if NEXT
[assembly: AssemblyVersion("1.0.6.0")]
[assembly: AssemblyInformationalVersion("1.0.6")]
#else
[assembly: AssemblyVersion("1.0.5.0")]
[assembly: AssemblyInformationalVersion("1.0.5")]
#endif

sealed class FixtureDesk : Form {
    [DllImport("user32.dll")]
    static extern bool ShowWindow(IntPtr window, int command);

    protected override bool ShowWithoutActivation { get { return true; } }
    protected override CreateParams CreateParams {
        get {
            var p = base.CreateParams;
            p.ExStyle |= 0x08000080; // WS_EX_NOACTIVATE | WS_EX_TOOLWINDOW
            p.ExStyle &= ~0x00040000; // WS_EX_APPWINDOW
            return p;
        }
    }

    [STAThread]
    static int Main() {
        var root = Directory.GetParent(Application.StartupPath).FullName;
        if (!File.Exists(Path.Combine(root, "fixture-only"))) return 1;
#if NEXT
        if (File.Exists(Path.Combine(root, "fail-restart"))) {
            File.WriteAllText(Path.Combine(root, "restart-attempt"), Application.ProductVersion);
            return 2;
        }
#endif
        using (var window = new FixtureDesk())
        using (var timeout = new Timer { Interval = 120000 }) {
            window.StartPosition = FormStartPosition.Manual;
            window.FormBorderStyle = FormBorderStyle.None;
            window.Bounds = new Rectangle(-30000, -30000, 1, 1);
            timeout.Tick += delegate { window.Close(); };
            window.Shown += delegate {
                ShowWindow(window.Handle, 4); // SW_SHOWNOACTIVATE
                var signal = Path.Combine(root, "fixture-pid");
                File.WriteAllText(signal + ".new", Process.GetCurrentProcess().Id.ToString());
                if (File.Exists(signal)) File.Replace(signal + ".new", signal, null);
                else File.Move(signal + ".new", signal);
                timeout.Start();
            };
            Application.Run(window);
        }
        return 0;
    }
}
