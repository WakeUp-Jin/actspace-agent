using System;
using System.IO;
using System.Security.AccessControl;
using System.Security.Principal;
using System.Text.RegularExpressions;

internal static partial class Runner {
    const InheritanceFlags Inherit = InheritanceFlags.ContainerInherit | InheritanceFlags.ObjectInherit;

    static void Ordinary(string path) {
        if ((File.GetAttributes(path) & FileAttributes.ReparsePoint) != 0)
            throw new IOException("Reparse points are not allowed in staging.");
    }

    static void InspectTree(string path, int depth) {
        if (depth > 64) throw new IOException("Staging path too deep.");
        Ordinary(path);
        foreach (var item in Directory.EnumerateFileSystemEntries(path)) {
            Ordinary(item);
            if (Directory.Exists(item)) InspectTree(item, depth + 1);
        }
    }

    // Only the newly created temporary trees are granted to this per-command SID.
    static void Grant(string path, SecurityIdentifier sid, FileSystemRights rights) {
        InspectTree(path, 0);
        var dir = new DirectoryInfo(path);
        var acl = dir.GetAccessControl();
        acl.AddAccessRule(new FileSystemAccessRule(sid, rights, Inherit,
            PropagationFlags.None, AccessControlType.Allow));
        dir.SetAccessControl(acl);
    }

    static void ProtectGit(string path) {
        string git = Path.Combine(path, ".git");
        string hooks = Path.Combine(git, "hooks");
        string config = Path.Combine(git, "config");
        foreach (string item in new[] { path, git, hooks, config }) Ordinary(item);
        if (new FileInfo(config).Length != 0 || Directory.GetFileSystemEntries(git).Length != 2 ||
            Directory.GetFileSystemEntries(hooks).Length != 0) throw new IOException("Unexpected Git metadata.");
        // No inherited grant on the empty placeholder. Its children inherit this owner-only ACL.
        var permissions = new DirectorySecurity();
        permissions.SetAccessRuleProtection(true, false);
        permissions.AddAccessRule(new FileSystemAccessRule(WindowsIdentity.GetCurrent().User,
            FileSystemRights.FullControl, Inherit, PropagationFlags.None, AccessControlType.Allow));
        new DirectoryInfo(git).SetAccessControl(permissions);
    }

    static string PowerShellLiteral(string value) {
        return "'" + Regex.Replace(value, "['\u2018-\u201B]", "$&$&") + "'";
    }

    static int Run(string[] args, IntPtr sid, string home) {
        if (!Regex.IsMatch(args[2], @"\Aactspace-appcontainer-[A-Za-z0-9]{6}\z"))
            throw new ArgumentException("Invalid staging directory.");
        string stage = Path.Combine(Path.GetTempPath(), args[2]);
        Ordinary(stage);
        var workspace = Path.Combine(stage, "workspace");
        var scratch = Path.Combine(stage, "scratch");
        var cwd = Path.GetFullPath(Path.Combine(workspace, args[3]));
        if (!cwd.Equals(workspace, StringComparison.OrdinalIgnoreCase) &&
            !cwd.StartsWith(workspace + "\\", StringComparison.OrdinalIgnoreCase))
            throw new IOException("Invalid working directory.");
        var principal = new SecurityIdentifier(sid);
        foreach (var tree in new[] { workspace, scratch }) {
            ProtectGit(tree);
            Grant(tree, principal, FileSystemRights.Modify);
        }
        string exe = Inbox;
        if (args[4] == "7") {
            var tools = Path.Combine(stage, "tools");
            Grant(tools, principal, FileSystemRights.ReadAndExecute);
            exe = Path.Combine(tools, "pwsh.exe");
        } else if (args[4] != "5") throw new ArgumentException("Unsupported PowerShell.");
        string python = Path.Combine(stage, "python");
        if (Directory.Exists(python)) Grant(python, principal, FileSystemRights.ReadAndExecute);
        else python = null;
        // Under an AppContainer, Windows PowerShell may not initialize a drive for C:.
        string script = "$ErrorActionPreference = 'Stop'\n" +
            // Server images may not auto-load the drive and output cmdlets in an isolated profile.
            (args[4] == "5" ? "Import-Module Microsoft.PowerShell.Management,Microsoft.PowerShell.Utility -ErrorAction Stop\n" : "") +
            "$null = New-PSDrive -Name Work -PSProvider FileSystem -Root " + PowerShellLiteral(workspace) + "\n" +
            "Set-Location -LiteralPath " + PowerShellLiteral("Work:\\" + cwd.Substring(workspace.Length).TrimStart('\\')) + "\n" +
            "[Environment]::CurrentDirectory = " + PowerShellLiteral(cwd) + "\n" + args[5];
        return PowerShell(exe, home, cwd, scratch, script, sid, python);
    }
}
