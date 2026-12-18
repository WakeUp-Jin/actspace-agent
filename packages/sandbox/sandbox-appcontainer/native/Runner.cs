using System;
using System.IO;
using System.Runtime.InteropServices;
using System.Security.Principal;
using System.Text;
using System.Threading;

internal static partial class Runner {
    static readonly string Inbox = Path.Combine(Environment.SystemDirectory, @"WindowsPowerShell\v1.0\powershell.exe");

    // Pass a single literal argument to -Command, preserving quotes, trailing slashes and Unicode.
    static string Quote(string value) {
        var text = new StringBuilder("\"");
        int slashes = 0;
        foreach (char c in value) {
            if (c == '\\') { slashes++; continue; }
            text.Append('\\', c == '"' ? slashes * 2 + 1 : slashes);
            text.Append(c);
            slashes = 0;
        }
        return text.Append('\\', slashes * 2).Append('"').ToString();
    }

    static int PowerShell(string exe, string home, string cwd, string scratch, string script, IntPtr sid, string python = null) {
        var temp = Directory.CreateDirectory(Path.Combine(home, "Temp")).FullName;
        var win = Environment.GetFolderPath(Environment.SpecialFolder.Windows);
        string path = Environment.SystemDirectory + ";" + Path.GetDirectoryName(exe);
        string env = "";
        if (python != null) {
            var shim = Path.Combine(python, "shim");
            path = shim + ";" + path;
            env = "ACTSPACE_PYTHON=" + Path.Combine(shim, "actspace-python.cmd") + "\0";
        }
        env += string.Join("\0", new[] {
            "ACTSPACE_SCRATCH=" + scratch, "APPDATA=" + home,
            "COMSPEC=" + Path.Combine(Environment.SystemDirectory, "cmd.exe"),
            "HOMEDRIVE=" + home.Substring(0, 2), "HOMEPATH=" + home.Substring(2),
            "LOCALAPPDATA=" + home, "PATH=" + path,
            "PATHEXT=.COM;.EXE;.BAT;.CMD", "POWERSHELL_TELEMETRY_OPTOUT=1",
            "PSModulePath=" + Path.Combine(Path.GetDirectoryName(exe), "Modules"),
            "SystemRoot=" + win, "TEMP=" + temp, "TMP=" + temp, "USERPROFILE=" + home, "WINDIR=" + win
        }) + "\0\0";
        var line = new StringBuilder(Quote(exe) + " -NoLogo -NoProfile -NonInteractive -Command " + Quote(script));
        return Execute(exe, line, env, cwd, sid);
    }

    static void Cleanup(string name) {
        for (int i = 0; i < 6; i++) {
            int hr = DeleteAppContainerProfile(name);
            if (hr == 0 || hr == unchecked((int)0x80070002) || hr == unchecked((int)0x80070490)) return;
            if (i == 5) Marshal.ThrowExceptionForHR(hr);
            Thread.Sleep(150);
        }
    }

    static int Main(string[] args) {
        try {
            Guid nonce;
            if (args.Length < 2 || !Guid.TryParseExact(args[1], "N", out nonce))
                throw new ArgumentException("Expected a per-command profile identifier.");
            string name = "ActSpace.Session." + nonce.ToString("N");
            if (args[0] == "--cleanup") { Cleanup(name); return 0; }
            bool probe = args[0] == "--probe" && args.Length == 2;
            if (!probe && (args[0] != "--run" || args.Length != 6))
                throw new ArgumentException("Invalid AppContainer request.");
            IntPtr sid;
            Marshal.ThrowExceptionForHR(CreateAppContainerProfile(name, name, "ActSpace", IntPtr.Zero, 0, out sid));
            try {
                IntPtr ptr;
                Marshal.ThrowExceptionForHR(GetAppContainerFolderPath(new SecurityIdentifier(sid).Value, out ptr));
                string home = Marshal.PtrToStringUni(ptr);
                Marshal.FreeCoTaskMem(ptr);
                if (!probe) return Run(args, sid, home);
                int result = PowerShell(Inbox, home, home, home, "exit 0", sid);
                if (result == 0) Console.WriteLine("appcontainer-v1");
                return result;
            } finally {
                FreeSid(sid);
                Cleanup(name);
            }
        } catch (Exception e) {
            Console.Error.WriteLine("AppContainer: " + e.Message);
            return 125;
        }
    }
}
