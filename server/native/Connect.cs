// Signs in to one shared network folder, for the account that Archivon runs with. All its programs can then use it.
// Node.js has no function for this. The password comes through stdin, so it is in no command line and no file.
// stdin, one line each, in Base64: \\server\share, user, password. stdout: the number that Windows answers, 0 is good.   clean-ok: made-up
// Built by scripts/build-native.mjs with the compiler that every Windows has.
using System;
using System.Runtime.InteropServices;
using System.Text;

static class Connect
{
    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
    class NetResource
    {
        public int Scope, Type, DisplayType, Usage;
        public string LocalName, RemoteName, Comment, Provider;
    }

    [DllImport("mpr.dll", CharSet = CharSet.Unicode)]
    static extern int WNetAddConnection2(NetResource resource, string password, string user, int flags);
    [DllImport("mpr.dll", CharSet = CharSet.Unicode)]
    static extern int WNetCancelConnection2(string name, int flags, bool force);

    const int Disk = 1, Temporary = 4;
    const int OtherLogin = 1219;                                  // Windows allows only one login for each server

    static string Read() { return Encoding.UTF8.GetString(Convert.FromBase64String(Console.In.ReadLine() ?? "")); }

    static int Main(string[] args)
    {
        string share = Read(), user = Read(), password = Read();
        if (!share.StartsWith(@"\\")) return 1;
        NetResource r = new NetResource(); r.Type = Disk; r.RemoteName = share;
        // As a service, every connection is our own and may be renewed. Somebody who works on this computer has
        // connections to the same server, with open files in them. Those are never touched.
        bool service = !Environment.UserInteractive;
        if (service && args.Length == 1 && args[0] == "new") WNetCancelConnection2(share, 0, true);
        int code = WNetAddConnection2(r, password, user, Temporary);
        if (code == OtherLogin && service)
        {
            WNetCancelConnection2(share, 0, true);
            WNetCancelConnection2(share.Substring(0, share.IndexOf('\\', 2)) + @"\IPC$", 0, true);
            code = WNetAddConnection2(r, password, user, Temporary);
        }
        Console.Out.Write(code);
        return 0;
    }
}
