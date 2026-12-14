using System;
using System.Text;
using System.Threading;
using System.Runtime.InteropServices;

// This helper is x64 only. Keep the job and all attribute buffers alive through CreateProcess.
internal static partial class Runner {
    const int ExtendedLimitInfo = 9, BasicAccountingInfo = 1, KillOnClose = 0x2000;
    const int ExtendedStartup = 0x80000, UnicodeEnvironment = 0x400;
    const int NoWindow = 0x8000000, Suspended = 4, UseStdHandles = 0x100;
    const int SecurityCapabilities = 0x20009, JobList = 0x2000D, HandleList = 0x20002;

    static void Attribute(IntPtr list, int key, IntPtr value, int bytes) {
        Check(UpdateProcThreadAttribute(list, 0, (IntPtr)key, value, (IntPtr)bytes,
            IntPtr.Zero, IntPtr.Zero), "process attribute " + key);
    }

    static IntPtr StreamHandle(int stream) {
        IntPtr self = GetCurrentProcess(), copy;
        Check(DuplicateHandle(self, GetStdHandle(stream), self, out copy, 0, true, 2), "stdio");
        return copy;
    }

    static void DrainJob(IntPtr job, IntPtr info) {
        Check(TerminateJobObject(job, 1), "stop child processes");
        for (int i = 0; i < 100; i++) {
            Check(QueryInformationJobObject(job, BasicAccountingInfo, info, 48, IntPtr.Zero), "read job");
            if (Marshal.ReadInt32(info, 40) == 0) return; // ActiveProcesses
            Thread.Sleep(20);
        }
        throw new Exception("Child processes did not exit.");
    }

    static int Execute(string exe, StringBuilder command, string env, string cwd, IntPtr sid) {
        IntPtr size = IntPtr.Zero;
        InitializeProcThreadAttributeList(IntPtr.Zero, 3, 0, ref size);
        Startup start = new Startup { cb = Marshal.SizeOf(typeof(Startup)), flags = UseStdHandles };
        bool initialized = false;
        Proc child = new Proc();
        IntPtr job = CreateJobObjectW(IntPtr.Zero, IntPtr.Zero);
        Check(job != IntPtr.Zero, "job");
        IntPtr envp = Marshal.StringToHGlobalUni(env);
        IntPtr info = Marshal.AllocHGlobal(144);
        IntPtr handles = Marshal.AllocHGlobal(32);
        IntPtr caps = Marshal.AllocHGlobal(Marshal.SizeOf(typeof(Caps)));
        try {
            Marshal.Copy(new byte[144], 0, info, 144);
            Marshal.WriteInt32(info, 16, KillOnClose);
            Check(SetInformationJobObject(job, ExtendedLimitInfo, info, 144), "job limits");
            start.list = Marshal.AllocHGlobal(size);
            Check(InitializeProcThreadAttributeList(start.list, 3, 0, ref size), "init");
            initialized = true;
            Marshal.StructureToPtr(new Caps { sid = sid }, caps, false);
            Attribute(start.list, SecurityCapabilities, caps, Marshal.SizeOf(typeof(Caps)));
            start.input = StreamHandle(-10);
            start.output = StreamHandle(-11);
            start.err = StreamHandle(-12);
            Marshal.WriteIntPtr(handles, 0, start.input);
            Marshal.WriteIntPtr(handles, 8, start.output);
            Marshal.WriteIntPtr(handles, 16, start.err);
            Marshal.WriteIntPtr(handles, 24, job);
            Attribute(start.list, HandleList, handles, 24);
            // Atomic assignment prevents cancellation from orphaning even a suspended child.
            Attribute(start.list, JobList, IntPtr.Add(handles, 24), 8);
            Check(CreateProcessW(exe, command, IntPtr.Zero, IntPtr.Zero, true,
                NoWindow | ExtendedStartup | UnicodeEnvironment | Suspended,
                envp, cwd, ref start, out child), "launch");
            IntPtr token;
            int isApp, length;
            Check(OpenProcessToken(child.process, 8, out token), "open token");
            try { Check(GetTokenInformation(token, 29, out isApp, 4, out length), "check token"); }
            finally { CloseHandle(token); }
            if (isApp != 1) throw new Exception("Expected an AppContainer token.");
            Check(ResumeThread(child.thread) != 0xffffffff, "resume");
            Check(WaitForSingleObject(child.process, 0xffffffff) == 0, "wait");
            uint code;
            Check(GetExitCodeProcess(child.process, out code), "exit status");
            DrainJob(job, info);
            return unchecked((int)code);
        } finally {
            CloseHandle(job);
            if (initialized) DeleteProcThreadAttributeList(start.list);
            foreach (var h in new[] { child.process, child.thread, start.input, start.output, start.err })
                if (h != IntPtr.Zero) CloseHandle(h);
            Marshal.FreeHGlobal(start.list);
            Marshal.FreeHGlobal(caps);
            Marshal.FreeHGlobal(handles);
            Marshal.FreeHGlobal(info);
            Marshal.FreeHGlobal(envp);
        }
    }
}
