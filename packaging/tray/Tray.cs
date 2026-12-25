// The small icon near the clock. It shows whether the Archivon service runs, and opens Archivon in the browser.
// It is a program of its own, because a Windows service can't show anything. It records nothing and needs no rights.
// It has no "exit": Windows itself can put an icon behind the small arrow. If it ended anyway, the Start menu brings it back.
// Built by scripts/build-release.mjs with the compiler that every Windows has: ArchivonTray.exe <url> <service> <he|en> [open]
// With "open", as from the Start menu, it opens the browser too.
using System;
using System.ComponentModel;
using System.Diagnostics;
using System.Drawing;
using System.Drawing.Imaging;
using System.IO;
using System.Reflection;
using System.ServiceProcess;
using System.Threading;
using System.Windows.Forms;

[assembly: AssemblyTitle("Archivon")]
[assembly: AssemblyProduct("Archivon")]
[assembly: AssemblyDescription("Archivon tray icon")]

static class Tray
{
    static string url, service;
    static bool hebrew;
    static NotifyIcon icon;
    static Icon normal, grey;
    static ToolStripMenuItem state, start;

    static string T(string he, string en) { return hebrew ? he : en; }

    [STAThread]
    static void Main(string[] args)
    {
        Uri u;
        if (args.Length < 3 || !Uri.TryCreate(args[0], UriKind.Absolute, out u) || !u.IsLoopback || u.Scheme != "http") return;
        url = u.AbsoluteUri; service = args[1]; hebrew = args[2] == "he";
        if (args.Length > 3 && args[3] == "open") Open();
        bool first;
        using (new Mutex(true, "Local\\" + service + "-tray", out first))
        {
            if (!first) return;
            Application.EnableVisualStyles();
            normal = new Icon(Icon.ExtractAssociatedIcon(Application.ExecutablePath), SystemInformation.SmallIconSize);
            using (Stream s = Assembly.GetExecutingAssembly().GetManifestResourceStream("logo.ico")) if (s != null) normal = new Icon(s, SystemInformation.SmallIconSize);
            grey = Grey(normal);

            ToolStripMenuItem open = new ToolStripMenuItem(T("פתיחת ארכיבון", "Open Archivon"), null, delegate { Open(); });
            open.Font = new Font(open.Font, FontStyle.Bold);
            state = new ToolStripMenuItem(""); state.Enabled = false;
            start = new ToolStripMenuItem(T("הפעלת ההקלטה", "Start recording"), null, delegate { Start(); });
            ToolStripMenuItem network = new ToolStripMenuItem(T("גישה ממחשבים אחרים …", "Access from other computers …"), null, delegate { Network(); });
            ContextMenuStrip menu = new ContextMenuStrip();
            menu.RightToLeft = hebrew ? RightToLeft.Yes : RightToLeft.No;
            menu.Items.AddRange(new ToolStripItem[] { open, state, start, network });
            menu.Opening += delegate { Look(); };

            icon = new NotifyIcon();
            icon.ContextMenuStrip = menu;
            icon.DoubleClick += delegate { Open(); };
            Look();
            icon.Visible = true;
            System.Windows.Forms.Timer timer = new System.Windows.Forms.Timer();
            timer.Interval = 10000;
            timer.Tick += delegate { Look(); };
            timer.Start();
            Application.Run();
            icon.Visible = false;
        }
    }

    static void Look()
    {
        string text; bool runs = false, canStart = false;
        try
        {
            using (ServiceController c = new ServiceController(service))
            {
                ServiceControllerStatus s = c.Status;
                runs = s == ServiceControllerStatus.Running;
                canStart = s == ServiceControllerStatus.Stopped;
                text = runs ? T("פועל", "Running") : canStart ? T("כבוי, לא מקליט", "Stopped, not recording") : T("רגע …", "One moment …");
            }
        }
        catch (InvalidOperationException) { text = T("לא מותקן", "Not installed"); }
        state.Text = text;
        start.Visible = canStart;
        icon.Icon = runs ? normal : grey;
        icon.Text = "Archivon: " + text;
    }

    static void Open() { try { Process.Start(url); } catch (Win32Exception) { } }

    /// Another program, which asks for administrator rights itself. It lies beside this one, with the same ending.
    static void Network()
    {
        string name = Path.GetFileName(Application.ExecutablePath).Replace("Tray", "Network");
        try { Process.Start(Path.Combine(Application.StartupPath, name), hebrew ? "he" : "en"); } catch (Win32Exception) { }
    }

    /// Windows asks for permission, because only administrators may start a service.
    static void Start()
    {
        ProcessStartInfo p = new ProcessStartInfo(Environment.SystemDirectory + "\\sc.exe", "start \"" + service + "\"");
        p.Verb = "runas"; p.UseShellExecute = true; p.WindowStyle = ProcessWindowStyle.Hidden;
        try { Process.Start(p); } catch (Win32Exception) { }          // the person said no
    }

    static Icon Grey(Icon from)
    {
        using (Bitmap a = from.ToBitmap())
        {
            Bitmap b = new Bitmap(a.Width, a.Height, PixelFormat.Format32bppArgb);
            for (int y = 0; y < a.Height; y++) for (int x = 0; x < a.Width; x++)
            {
                Color c = a.GetPixel(x, y); int g = (c.R * 3 + c.G * 6 + c.B) / 10;
                b.SetPixel(x, y, Color.FromArgb(c.A, g, g, g));
            }
            return Icon.FromHandle(b.GetHicon());
        }
    }
}
