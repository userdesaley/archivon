// The window "Archivon network access": lets other computers open Archivon, and shows what they need.
// It only asks and shows. The work is done by server\src\tools\setup of the installed version, which also takes
// everything back when something fails. It lies in the folder "setup" of the program: ArchivonNetwork.exe <he|en>
// Built by scripts/build-release.mjs with the compiler that every Windows has.
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.Reflection;
using System.Text;
using System.Threading.Tasks;
using System.Web.Script.Serialization;
using System.Windows.Forms;

[assembly: AssemblyTitle("Archivon network access")]
[assembly: AssemblyProduct("Archivon")]

class NetworkWindow : Form
{
    const string Guide = "https://github.com/userdesaley/archivon/blob/main/docs/other-computers.md"; // clean-ok: the public page
    readonly bool he;
    readonly RadioButton here = new RadioButton(), others = new RadioButton();
    readonly TextBox names = new TextBox(), port = new TextBox(), address = new TextBox(), file = new TextBox();
    readonly Label state = new Label(), message = new Label();
    readonly Button apply = new Button(), copy = new Button(), show = new Button();
    readonly GroupBox need = new GroupBox();
    readonly TableLayoutPanel certificate = new TableLayoutPanel();
    readonly JavaScriptSerializer json = new JavaScriptSerializer();

    string T(string hebrew, string english) { return he ? hebrew : english; }

    NetworkWindow(bool hebrew)
    {
        he = hebrew;
        Text = T("גישה לארכיבון ממחשבים אחרים", "Archivon network access");
        Font = new Font("Segoe UI", 10F);
        AutoScaleMode = AutoScaleMode.Font;
        RightToLeft = he ? RightToLeft.Yes : RightToLeft.No;
        RightToLeftLayout = he;
        FormBorderStyle = FormBorderStyle.FixedDialog; MaximizeBox = false; StartPosition = FormStartPosition.CenterScreen;
        AutoSize = true; AutoSizeMode = AutoSizeMode.GrowAndShrink;
        using (Stream s = Assembly.GetExecutingAssembly().GetManifestResourceStream("logo.ico")) if (s != null) Icon = new Icon(s);

        TableLayoutPanel all = Column(596); all.Padding = new Padding(18);
        state.Font = new Font(Font.FontFamily, 12F, FontStyle.Bold);
        Add(all, state, 12);
        here.Text = T("רק המחשב הזה יכול לפתוח את ארכיבון", "Only this computer may open Archivon");
        others.Text = T("גם מחשבים אחרים ברשת הזו (עם HTTPS)", "Other computers in this network too (with HTTPS)");
        Add(all, here, 2); Add(all, others, 10);
        Add(all, Words(T("השם וכתובת ה־IP שמקלידים במחשבים האחרים, מופרדים בפסיקים:", "The name and IP address that people type on the other computers, with commas:")), 2);
        names.RightToLeft = RightToLeft.No; names.Width = 540; Add(all, names, 8);
        Add(all, Words(T("פורט:", "Port:")), 2);
        port.RightToLeft = RightToLeft.No; port.Width = 90; Add(all, port, 12);
        apply.Text = T("שמירה", "Save"); apply.AutoSize = true; apply.Padding = new Padding(14, 4, 14, 4); Add(all, apply, 4);
        Add(all, Words(T("ארכיבון מופעל מחדש, וההקלטה נעצרת לכמה שניות.", "Archivon starts again for this, and recording stops for a few seconds.")), 8);
        Add(all, message, 10);

        need.Text = T("מה צריך במחשבים האחרים", "What the other computers need"); need.AutoSize = true; need.Padding = new Padding(12);
        TableLayoutPanel inside = Column(530);
        Add(inside, Words(T("1. פותחים בדפדפן את הכתובת:", "1. Open this address in the browser:")), 2);
        Add(inside, Line(address, copy, T("העתקה", "Copy")), 10);
        certificate.AutoSize = true; certificate.ColumnCount = 1; certificate.Margin = new Padding(0);
        Add(certificate, Words(T("2. לפני כן, פעם אחת בכל מחשב: מעבירים אליו את הקובץ הזה, לוחצים עליו פעמיים ומתקינים אותו תחת \"Trusted Root Certification Authorities\":", "2. Before that, once on each computer: copy this file there, double-click it, and install it under \"Trusted Root Certification Authorities\":")), 2);
        Add(certificate, Line(file, show, T("הצגת הקובץ", "Show the file")), 6);
        Add(inside, certificate, 0);
        LinkLabel guide = new LinkLabel(); guide.Text = T("מדריך מלא (באינטרנט)", "Complete guide (on the internet)"); guide.AutoSize = true;
        guide.LinkClicked += delegate { AsUser(Guide); };
        Add(inside, guide, 0);
        inside.Location = new Point(12, 26); need.Controls.Add(inside);
        Add(all, need, 0);
        Controls.Add(all);

        EventHandler look = delegate { names.Enabled = port.Enabled = others.Checked && apply.Enabled; };
        here.CheckedChanged += look; others.CheckedChanged += look; apply.EnabledChanged += look;
        apply.Click += delegate { Ask(true); };
        copy.Click += delegate { if (address.Text != "") Clipboard.SetText(address.Text); };
        show.Click += delegate { AsUser("/select,\"" + file.Text + "\""); };
        AcceptButton = apply;
    }

    static TableLayoutPanel Column(int width) { TableLayoutPanel p = new TableLayoutPanel(); p.AutoSize = true; p.ColumnCount = 1; p.MinimumSize = new Size(width, 0); p.Margin = new Padding(0); return p; }
    static void Add(TableLayoutPanel p, Control c, int below) { if (c is Label || c is RadioButton) { c.AutoSize = true; c.MaximumSize = new Size(520, 0); } c.Margin = new Padding(0, 0, 0, below); c.Anchor = AnchorStyles.Left | AnchorStyles.Top; p.Controls.Add(c); }
    static Label Words(string text) { Label l = new Label(); l.Text = text; return l; }
    static Control Line(TextBox box, Button button, string text)
    {
        FlowLayoutPanel p = new FlowLayoutPanel(); p.AutoSize = true; p.WrapContents = false; p.Margin = new Padding(0);
        box.ReadOnly = true; box.Width = 380; box.RightToLeft = RightToLeft.No; box.Margin = new Padding(0, 4, 0, 0);
        button.Text = text; button.AutoSize = true; button.Margin = new Padding(8, 0, 8, 0);
        p.Controls.Add(box); p.Controls.Add(button); return p;
    }

    /// The Explorer opens it, so a browser doesn't get the administrator rights of this window.
    static void AsUser(string what) { try { Process.Start(Environment.GetFolderPath(Environment.SpecialFolder.Windows) + "\\explorer.exe", what); } catch (Exception) { } }

    static string Program_ { get { return Path.GetDirectoryName(Application.StartupPath); } }

    Dictionary<string, object> Read(string f) { return json.Deserialize<Dictionary<string, object>>(File.ReadAllText(f, Encoding.UTF8)); }

    /// Runs the tool of the installed version, and gives back its answer.
    Dictionary<string, object> Run(Dictionary<string, object> question)
    {
        Dictionary<string, object> installed = Read(Path.Combine(Program_, "installed.json"));
        string app = Path.Combine(Program_, "versions", (string)installed["version"]);
        // This folder is closed for everybody but administrators and Archivon.
        string folder = Path.Combine((string)installed["data"], "state");
        string id = Guid.NewGuid().ToString("N"), answers = Path.Combine(folder, "network-" + id + ".json"), result = Path.Combine(folder, "network-" + id + ".txt");
        try
        {
            File.WriteAllText(answers, json.Serialize(question), new UTF8Encoding(false));
            ProcessStartInfo p = new ProcessStartInfo(Path.Combine(app, "node", "node.exe"), "\"" + Path.Combine(app, "server", "src", "tools", "setup", "setup.js") + "\" network --program \"" + Program_ + "\" --answers \"" + answers + "\" --result \"" + result + "\"");
            p.UseShellExecute = false; p.CreateNoWindow = true; p.WorkingDirectory = app;
            using (Process x = Process.Start(p)) x.WaitForExit();
            return Read(result);
        }
        finally { File.Delete(answers); File.Delete(result); }
    }

    async void Ask(bool change)
    {
        Dictionary<string, object> q = new Dictionary<string, object>();
        q["language"] = he ? "he" : "en"; q["change"] = change; q["others"] = others.Checked; q["names"] = names.Text; q["port"] = port.Text.Trim();
        apply.Enabled = here.Enabled = others.Enabled = false;
        message.ForeColor = SystemColors.ControlText;
        message.Text = change ? T("רגע, ארכיבון מופעל מחדש …", "One moment, Archivon is starting again …") : T("רגע …", "One moment …");
        UseWaitCursor = true;
        Dictionary<string, object> a = null; string wrong = null;
        try { a = await Task.Run(() => Run(q)); } catch (Exception e) { wrong = e.Message; }
        UseWaitCursor = false;
        if (a != null && !(bool)a["good"]) wrong = (string)a["text"];
        if (wrong != null) { message.ForeColor = Color.FromArgb(180, 30, 30); message.Text = wrong; } else { Show(a); if (!change) message.Text = ""; }
        // Without knowing how it is now, nothing may be changed.
        apply.Enabled = here.Enabled = others.Enabled = change || wrong == null;
    }

    void Show(Dictionary<string, object> a)
    {
        bool on = (bool)a["others"], own = (bool)a["own"];
        here.Checked = !on; others.Checked = on;
        names.Text = string.Join(", ", ((System.Collections.ArrayList)a["names"]).ToArray());
        port.Text = Convert.ToString(a["port"]);
        state.Text = on ? T("מחשבים אחרים יכולים לפתוח את ארכיבון", "Other computers can open Archivon") : T("רק המחשב הזה יכול לפתוח את ארכיבון", "Only this computer can open Archivon");
        state.ForeColor = on ? Color.FromArgb(20, 120, 60) : SystemColors.ControlText;
        address.Text = a["address"] as string ?? ""; file.Text = a["authority"] as string ?? "";
        need.Visible = on; certificate.Visible = own && file.Text != "";
        object fresh; a.TryGetValue("newCertificate", out fresh);
        message.ForeColor = Color.FromArgb(20, 120, 60);
        message.Text = fresh is bool && (bool)fresh ? T("נשמר. נוצרה תעודה חדשה, ולכן צריך להתקין את הקובץ למטה בכל המחשבים האחרים.", "Saved. There is a new certificate, so install the file below on all other computers.") : T("נשמר.", "Saved.");
    }

    [STAThread]
    static void Main(string[] args)
    {
        Application.EnableVisualStyles(); Application.SetCompatibleTextRenderingDefault(false);
        NetworkWindow w = new NetworkWindow(args.Length > 0 && args[0] == "he");
#if PREVIEW
        // Only for looking at it while developing: ArchivonNetwork.exe he state.json picture.png
        w.Show(w.Read(args[1])); w.StartPosition = FormStartPosition.Manual; w.Location = new Point(-4000, 0); w.Show(); Application.DoEvents(); w.PerformLayout();
        using (Bitmap b = new Bitmap(w.Width, w.Height)) { w.DrawToBitmap(b, new Rectangle(0, 0, w.Width, w.Height)); b.Save(args[2]); }
#else
        w.Shown += delegate { w.Ask(false); };
        Application.Run(w);
#endif
    }
}
