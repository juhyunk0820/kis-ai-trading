using System;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.Linq;
using System.Reflection;
using System.Windows.Forms;

internal static partial class DeskLauncher {
    const string Title = "KIS AI Trading";
    const string ManageTitle = Title + " 관리";
    static readonly Color Night=Color.FromArgb(12,22,35), Panel=Color.FromArgb(25,43,62),
        Mint=Color.FromArgb(113,225,202), Ink=Color.FromArgb(233,243,253), Muted=Color.FromArgb(172,195,214);

    static void Install(Installation app) {
        DeskUpdater.CheckPath(Directory.CreateDirectory(Home));
        var target=Path.Combine(Home,"TradingDesk.Launcher.exe");
        var desktop=Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.DesktopDirectory),Title+".lnk");
        var management=Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.Programs),ManageTitle+".lnk");
        dynamic shell=Activator.CreateInstance(Type.GetTypeFromProgID("WScript.Shell",true));
        foreach (var link in new[]{desktop,management}) {
            if (File.Exists(link) && !Paths.Equals((string)shell.CreateShortcut(link).TargetPath,target))
                throw new IOException("다른 바로가기가 같은 이름을 사용합니다.");
        }
        if (!Paths.Equals(target,Application.ExecutablePath)) {
            var temp=Path.Combine(Home,Guid.NewGuid().ToString("N")+".tmp");
            File.Copy(Application.ExecutablePath,temp);
            if (File.Exists(target)) File.Replace(temp,target,null);
            else File.Move(temp,target);
        }
        Register(app);
        foreach (var link in new[]{desktop,management}) {
            dynamic shortcut=shell.CreateShortcut(link);
            shortcut.TargetPath=target;
            shortcut.WorkingDirectory=Home;
            shortcut.Arguments=link==management ? "--manage" : "";
            shortcut.IconLocation=target+",0";
            shortcut.Description=link==management ? "설치 위치와 백업 확인" : "등록된 최신 설치본 열기";
            shortcut.Save();
        }
    }

    static Button ActionButton(string text, int left, int top, int width, bool primary=false) {
        var button=new Button { Text=text, Location=new Point(left,top), Size=new Size(width,38),
            BackColor=primary ? Mint : Panel, ForeColor=primary ? Night : Ink,
            FlatStyle=FlatStyle.Flat, Cursor=Cursors.Hand, UseVisualStyleBackColor=false };
        button.FlatAppearance.BorderSize=0;
        return button;
    }

    static Label Caption(string text, int y, int height, float size, Color color, bool bold=false) {
        return new Label { Text=text, Left=28, Top=y, Width=690, Height=height, ForeColor=color,
            UseMnemonic=false, AutoEllipsis=true, TextAlign=ContentAlignment.MiddleLeft,
            Font=new Font("Malgun Gothic",size,bold ? FontStyle.Bold : FontStyle.Regular) };
    }

    static void OpenFolder(string path) {
        DeskUpdater.CheckPath(new DirectoryInfo(path));
        Process.Start(new ProcessStartInfo(path){UseShellExecute=true,Verb="open"});
    }

    static void Manage() {
        using(var f=new Form()) {
            f.SuspendLayout();
            f.Text=ManageTitle;
            f.Icon=Icon.ExtractAssociatedIcon(Assembly.GetExecutingAssembly().Location);
            f.Font=new Font("Malgun Gothic",10);
            f.StartPosition=FormStartPosition.CenterScreen;
            f.FormBorderStyle=FormBorderStyle.FixedSingle;
            f.MaximizeBox=false;
            f.ClientSize=new Size(748,524);
            f.BackColor=Night;
            f.ForeColor=Ink;
            f.AutoScaleDimensions=new SizeF(96,96);
            f.AutoScaleMode=AutoScaleMode.Dpi;
            var version=Caption("",48,46,19,Ink,true);
            version.Width=495;
            var run=ActionButton("앱 실행",584,51,136,true);
            var path=new TextBox { Left=28,Top=105,Width=691,ReadOnly=true,BorderStyle=BorderStyle.None,
                BackColor=Night,ForeColor=Muted };
            var browse=ActionButton("설치 폴더 열기",28,146,148);
            var change=ActionButton("설치 위치 변경",186,146,148);
            var refresh=ActionButton("새로고침",611,146,109);
            var previous=Caption("이전 버전",206,32,12,Ink,true);
            var list=new ListBox {Left=28,Top=248,Width=692,Height=162,IntegralHeight=false,BorderStyle=BorderStyle.None,
                BackColor=Panel,ForeColor=Ink,HorizontalScrollbar=true,Font=new Font("Malgun Gothic",11)};
            var open=ActionButton("백업 폴더 열기",565,427,155);
            var note=Caption("백업은 자동으로 실행되지 않습니다.",426,40,10,Muted);
            note.Width=518;
            var hint=Caption("앱에서 공지사항을 열어 업데이트하세요. 설치가 끝나면 이 경로에서 새 버전을 엽니다.",475,29,9,Muted);
            f.Controls.AddRange(new Control[]{Caption("KIS AI TRADING    /    설치 관리",17,27,10,Mint,true),
                version,run,path,browse,change,refresh,previous,list,note,open,hint});
            Action reload=delegate {
                list.Items.Clear();
                previous.Text="확인된 백업";
                try {
                    var current=Registered();
                    version.Text="현재 설치 버전   v"+current.Version;
                    path.Text=current.Root;
                    browse.Enabled=run.Enabled=true;
                    try {
                        foreach (var item in Backups(current).OrderByDescending(x=>x.Version))
                            list.Items.Add(new BackupRow(item));
                        previous.Text="확인된 백업   "+list.Items.Count+"개";
                    } catch (Exception) {previous.Text="백업 목록을 읽을 수 없습니다.";}
                } catch (Exception) {
                    version.Text="설치 위치를 확인해 주세요";
                    path.Text="공식 패키지의 TradingDesk.exe를 선택하세요. 백업과 임시 폴더는 사용할 수 없습니다.";
                    browse.Enabled=run.Enabled=false;
                }
                open.Enabled=false;
            };
            list.SelectedIndexChanged+=delegate {open.Enabled=list.SelectedItem!=null;};
            open.Click+=delegate {
                var entry=list.SelectedItem as BackupRow;
                if (entry==null) return;
                try {OpenFolder(entry.Value.Root);} catch(Exception){reload();}
            };
            browse.Click+=delegate {try {OpenFolder(Registered().Root);} catch(Exception){reload();}};
            change.Click+=delegate {
                using (var picker=new OpenFileDialog { Title="공식 설치 폴더의 TradingDesk.exe 선택", Filter="KIS AI Trading|TradingDesk.exe",RestoreDirectory=true }) {
                    if(picker.ShowDialog(f)!=DialogResult.OK) return;
                    try {
                        if (!Paths.Equals(Path.GetFileName(picker.FileName),App)) throw new InvalidDataException();
                        var selected=Inspect(Path.GetDirectoryName(picker.FileName),false);
                        if (MessageBox.Show(f,"이 위치의 v"+selected.Version+"을 사용하시겠습니까?\n\n"+selected.Root,
                            ManageTitle,MessageBoxButtons.OKCancel)==DialogResult.OK) Register(selected);
                    } catch(Exception) {MessageBox.Show(f,"설치 정보가 올바르지 않거나 백업·임시 폴더입니다. 기존 경로를 유지합니다.",ManageTitle);}
                }
                reload();
            };
            run.Click+=delegate {
                try { if(Launch()) f.Close(); else MessageBox.Show(f,"업데이트가 끝나면 다시 실행하세요.",ManageTitle); }
                catch (Exception) { reload(); MessageBox.Show(f,"앱을 열 수 없습니다. 설치 위치와 파일을 확인하세요.",ManageTitle); }
            };
            refresh.Click+=delegate {reload();};
            f.Shown+=delegate {reload();};
            f.ResumeLayout(true);
            Application.Run(f);
        }
    }

    sealed class BackupRow {
        internal readonly Installation Value;
        internal BackupRow(Installation entry){ Value=entry; }
        public override string ToString(){return "  v"+Value.Version+"      "+Path.GetFileName(Value.Root);}
    }
}
