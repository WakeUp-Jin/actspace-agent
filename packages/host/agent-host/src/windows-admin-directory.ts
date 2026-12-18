import { execFile } from "node:child_process";
import { join } from "node:path";
import { promisify } from "node:util";

// Create with an explicit, inheritable user-only DACL. Never rewrite an existing
// directory's permissions. Check the owner and grants before either side uses it.
const checkDirectory = `
$ErrorActionPreference = "Stop"
$path = $env:ACTSPACE_ADMIN_DIR
$user = [Security.Principal.WindowsIdentity]::GetCurrent().User
if ($env:ACTSPACE_ADMIN_CREATE -eq "1" -and ![IO.Directory]::Exists($path)) {
  $acl = [Security.AccessControl.DirectorySecurity]::new()
  $acl.SetOwner($user)
  $acl.SetAccessRuleProtection($true, $false)
  $acl.AddAccessRule([Security.AccessControl.FileSystemAccessRule]::new(
    $user, "FullControl", "ContainerInherit,ObjectInherit", "None", "Allow"))
  [void][IO.Directory]::CreateDirectory($path, $acl)
}
$dir = [IO.DirectoryInfo]::new($path)
if ($dir.Attributes -band [IO.FileAttributes]::ReparsePoint) { throw "Unsafe admin directory" }
$acl = $dir.GetAccessControl()
$sid = [Security.Principal.SecurityIdentifier]
if ($acl.GetOwner($sid) -ne $user -or !$acl.AreAccessRulesProtected) { throw "Unsafe admin owner or inheritance" }
$rules = $acl.GetAccessRules($true, $true, $sid)
if ($rules.Count -ne 1 -or $rules[0].IdentityReference -ne $user -or
    $rules[0].AccessControlType -ne "Allow" -or $rules[0].InheritanceFlags -ne 3) { throw "Unsafe admin permissions" }
`;

export async function windowsAdminDirectory(path: string, create: boolean): Promise<void> {
  const powershell = join(process.env.SystemRoot ?? "C:\\Windows", "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
  await promisify(execFile)(powershell, ["-NoProfile", "-NonInteractive", "-Command", checkDirectory], {
    // A cold Windows PowerShell launch on the hosted runner can exceed ten seconds.
    windowsHide: true, timeout: 30_000,
    env: { ...process.env, ACTSPACE_ADMIN_DIR: path, ACTSPACE_ADMIN_CREATE: create ? "1" : "0" },
  });
}
