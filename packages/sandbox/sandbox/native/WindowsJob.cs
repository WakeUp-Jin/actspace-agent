using System;
using System.ComponentModel;
using System.Runtime.InteropServices;
using System.Text;

// Windows x64. The supervisor joins the job before it starts the command, so
// cancellation never needs to take a snapshot of a changing process tree.
internal static class WindowsJob {
    const int ExtendedLimitInfo = 9, KillOnClose = 0x2000, UseStdHandles = 0x100, NoWindow = 0x08000000;
    [StructLayout(LayoutKind.Sequential)] struct Startup {
        public int size; public IntPtr reserved,desktop,title;
        public int x,y,width,height,columns,rows,fill,flags; public short show,extraSize;
        public IntPtr extra,input,output,error;
    }
    [StructLayout(LayoutKind.Sequential)] struct ProcessInfo {
        public IntPtr process,thread; public uint pid,tid;
    }
    [DllImport("kernel32.dll", SetLastError=true)] static extern IntPtr CreateJobObjectW(IntPtr attributes, IntPtr name);
    [DllImport("kernel32.dll", SetLastError=true)] static extern bool SetInformationJobObject(IntPtr job, int kind, byte[] data, int size);
    [DllImport("kernel32.dll", SetLastError=true)] static extern bool AssignProcessToJobObject(IntPtr job, IntPtr process);
    [DllImport("kernel32.dll")] static extern IntPtr GetCurrentProcess();
    [DllImport("kernel32.dll")] static extern IntPtr GetStdHandle(int stream);
    [DllImport("kernel32.dll", SetLastError=true, CharSet=CharSet.Unicode, ExactSpelling=true)]
    static extern bool CreateProcessW(string app, StringBuilder line, IntPtr processAttributes, IntPtr threadAttributes,
        bool inherit, int flags, IntPtr environment, IntPtr directory, ref Startup startup, out ProcessInfo info);
    [DllImport("kernel32.dll", SetLastError=true)] static extern uint WaitForSingleObject(IntPtr handle, uint ms);
    [DllImport("kernel32.dll", SetLastError=true)] static extern bool GetExitCodeProcess(IntPtr process, out int status);
    [DllImport("kernel32.dll")] static extern bool CloseHandle(IntPtr handle);

    static void Check(bool ok) {
        if (!ok) throw new Win32Exception(Marshal.GetLastWin32Error());
    }

    static void SetCleanup(IntPtr job, int flags) {
        // JOBOBJECT_EXTENDED_LIMIT_INFORMATION on x64, BasicLimitInformation.LimitFlags.
        byte[] info = new byte[144];
        BitConverter.GetBytes(flags).CopyTo(info, 16);
        Check(SetInformationJobObject(job, ExtendedLimitInfo, info, info.Length));
    }

    static int Main(string[] args) {
        if (args.Length == 0 || Console.ReadLine() != "go") return 1;
        IntPtr job = CreateJobObjectW(IntPtr.Zero, IntPtr.Zero);
        try {
            Check(job != IntPtr.Zero);
            SetCleanup(job, KillOnClose);
            Check(AssignProcessToJobObject(job, GetCurrentProcess()));
            // Remove only our executable. Node already quoted the original argv.
            string line = Environment.CommandLine;
            int end = line[0] == '"' ? line.IndexOf('"', 1) + 1 : line.IndexOf(' ');
            if (end <= 0) throw new ArgumentException("Missing command.");
            Startup startup = new Startup { size = Marshal.SizeOf(typeof(Startup)), flags = UseStdHandles,
                input = GetStdHandle(-10), output = GetStdHandle(-11), error = GetStdHandle(-12) };
            ProcessInfo child;
            Check(CreateProcessW(args[0], new StringBuilder(line.Substring(end).TrimStart()), IntPtr.Zero, IntPtr.Zero,
                true, NoWindow, IntPtr.Zero, IntPtr.Zero, ref startup, out child));
            CloseHandle(child.thread);
            try {
                Check(WaitForSingleObject(child.process, uint.MaxValue) == 0);
                int code;
                Check(GetExitCodeProcess(child.process, out code));
                // Ordinary completion may leave an intentionally started service running.
                SetCleanup(job, 0);
                return code;
            } finally { CloseHandle(child.process); }
        } catch (Exception error) {
            Console.Error.WriteLine("Windows command launch failed: " + error.Message);
            return 1;
        } finally { CloseHandle(job); }
    }
}
