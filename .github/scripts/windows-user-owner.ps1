#Requires -Version 7.0
# CI only. The installer must also run without administrative membership.
param([ValidateSet('probe', 'verify', 'framework', 'runtime-tests')][string]$Check)
$ErrorActionPreference = 'Stop'
if (-not $IsWindows) { throw 'The Windows CI token owner helper requires Windows.' }

if (-not ('StudioCiTokenOwner' -as [type])) {
    Add-Type -TypeDefinition @'
using System;
using System.ComponentModel;
using System.Runtime.InteropServices;
using System.Security.Principal;
using Microsoft.Win32.SafeHandles;

public static class StudioCiTokenOwner
{
    private const uint TokenAssignPrimary = 0x0001;
    private const uint TokenDuplicate = 0x0002;
    private const uint TokenQuery = 0x0008;
    private const uint TokenAdjustDefault = 0x0080;
    private const int TokenUser = 1;
    private const int TokenOwner = 4;
    private const int TokenDefaultDacl = 6;
    private const int InsufficientBuffer = 122;

    [StructLayout(LayoutKind.Sequential)]
    private struct Group { public IntPtr Sid; public uint Attributes; }
    [StructLayout(LayoutKind.Sequential)]
    private struct Child { public IntPtr Process, Thread; public uint ProcessId, ThreadId; }
    [DllImport("advapi32.dll", SetLastError = true)]
    private static extern bool CreateRestrictedToken(SafeAccessTokenHandle source, uint flags,
        uint count, ref Group disabled, uint deleteCount, IntPtr deleted,
        uint restrictCount, IntPtr restricted, out SafeAccessTokenHandle result);
    [DllImport("advapi32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    private static extern bool CreateProcessAsUser(SafeAccessTokenHandle token, string image,
        System.Text.StringBuilder command, IntPtr processSecurity, IntPtr threadSecurity,
        bool inherit, uint flags, IntPtr environment, string cwd, IntPtr startup, out Child child);
    [DllImport("kernel32.dll", EntryPoint = "GetStartupInfoW")]
    private static extern void GetStartupInfo(IntPtr startup);
    [DllImport("kernel32.dll")]
    private static extern uint WaitForSingleObject(IntPtr handle, uint timeout);
    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern bool GetExitCodeProcess(IntPtr handle, out uint code);
    [DllImport("kernel32.dll")]
    private static extern bool CloseHandle(IntPtr handle);

    // Only launch the fixed CI checks, as the same user with the
    // Administrators SID disabled and maximum privileges removed. Studio's
    // normal startup checks must succeed. Never retry with the original token.
    public static int RunCheck(string node, string cwd, string check)
    {
        if (!OpenProcessToken(GetCurrentProcess(), TokenQuery | TokenDuplicate | TokenAssignPrimary | TokenAdjustDefault, out var source))
            throw new InvalidOperationException("OpenProcessToken failed.", new Win32Exception());
        using (source)
        using (var admin = new IdentityReferenceBuffer())
        {
            var group = new Group { Sid = admin.Sid };
            if (!CreateRestrictedToken(source, 1, 1, ref group, 0, IntPtr.Zero, 0, IntPtr.Zero, out var limited))
                throw new InvalidOperationException("CreateRestrictedToken failed.", new Win32Exception());
            using (limited)
            {
                // A service runner can default new kernel objects to Administrators
                // and SYSTEM. Descendants must still be able to initialize after
                // the Administrators SID becomes deny-only. Change only this
                // restricted token's default for newly created objects.
                var user = WindowsIdentity.GetCurrent().User.Value;
                var acl = new System.Security.AccessControl.RawSecurityDescriptor(
                    "D:(A;;GA;;;SY)(A;;GA;;;" + user + ")").DiscretionaryAcl;
                var bytes = new byte[acl.BinaryLength];
                acl.GetBinaryForm(bytes, 0);
                var buffer = Marshal.AllocHGlobal(IntPtr.Size + bytes.Length);
                try {
                    var data = IntPtr.Add(buffer, IntPtr.Size);
                    Marshal.Copy(bytes, 0, data, bytes.Length);
                    Marshal.WriteIntPtr(buffer, data);
                    if (!SetTokenInformation(limited, TokenDefaultDacl, buffer, IntPtr.Size + bytes.Length))
                        throw new Win32Exception();
                } finally { Marshal.FreeHGlobal(buffer); }
                string args;
                switch (check) {
                    case "probe":
                    case "verify":
                        args = ".github/scripts/release-smoke.mjs " + check;
                        break;
                    case "framework":
                        args = "\"" + System.IO.Path.Combine(System.IO.Path.GetDirectoryName(node),
                            "node_modules", "npm", "bin", "npm-cli.js") + "\" --workspace aws-studio test";
                        break;
                    case "runtime-tests":
                        args = "scripts/with-test-project.mjs node --import tsx --test --test-concurrency=1 " +
                            "packages/aws-studio/test/cdk/aws-connections.test.ts " +
                            "packages/aws-studio/test/windows-powershell.test.ts " +
                            "packages/aws-studio/local/invocation/test/development-log-collector.test.ts " +
                            "client-app/test/deploy-tether.test.ts " +
                            "client-app/test/agent-runtime-release.test.ts " +
                            "client-app/test/agent-runtime-upgrade.test.ts " +
                            "client-app/test/private-directory.test.ts " +
                            "client-app/test/source-safety.test.ts " +
                            "client-app/test/aws-connections-configuration.test.ts " +
                            "client-app/test/deploy-service.test.ts";
                        break;
                    default: throw new ArgumentException("Unknown CI check");
                }
                var cmd = new System.Text.StringBuilder("\"" + node + "\" " + args);
                GetStartupInfo(admin.Startup);
                if (!CreateProcessAsUser(limited, node, cmd, IntPtr.Zero, IntPtr.Zero, true,
                    0, IntPtr.Zero, cwd, admin.Startup, out var child)) throw new InvalidOperationException("CreateProcessAsUser failed.", new Win32Exception());
                try {
                    if (WaitForSingleObject(child.Process, uint.MaxValue) != 0 ||
                        !GetExitCodeProcess(child.Process, out var result)) throw new Win32Exception();
                    return (int)result;
                } finally { CloseHandle(child.Thread); CloseHandle(child.Process); }
            }
        }
    }

    private sealed class IdentityReferenceBuffer : IDisposable
    {
        public readonly IntPtr Sid, Startup;
        public IdentityReferenceBuffer() {
            var admin = new SecurityIdentifier(WellKnownSidType.BuiltinAdministratorsSid, null);
            var bytes = new byte[admin.BinaryLength];
            admin.GetBinaryForm(bytes, 0);
            Sid = Marshal.AllocHGlobal(bytes.Length);
            Marshal.Copy(bytes, 0, Sid, bytes.Length);
            Startup = Marshal.AllocHGlobal(IntPtr.Size == 8 ? 104 : 68);
        }
        public void Dispose() { Marshal.FreeHGlobal(Startup); Marshal.FreeHGlobal(Sid); }
    }

    [DllImport("kernel32.dll")]
    private static extern IntPtr GetCurrentProcess();

    [DllImport("advapi32.dll", SetLastError = true)]
    [return: MarshalAs(UnmanagedType.Bool)]
    private static extern bool OpenProcessToken(IntPtr process, uint access, out SafeAccessTokenHandle token);

    [DllImport("advapi32.dll", SetLastError = true)]
    [return: MarshalAs(UnmanagedType.Bool)]
    private static extern bool GetTokenInformation(SafeAccessTokenHandle token, int informationClass, IntPtr information, int length, out int required);

    [DllImport("advapi32.dll", SetLastError = true)]
    [return: MarshalAs(UnmanagedType.Bool)]
    private static extern bool SetTokenInformation(SafeAccessTokenHandle token, int informationClass, IntPtr information, int length);

    private static IntPtr ReadInformation(SafeAccessTokenHandle token, int informationClass)
    {
        int required;
        bool result = GetTokenInformation(token, informationClass, IntPtr.Zero, 0, out required);
        int error = Marshal.GetLastWin32Error();
        if (result || error != InsufficientBuffer || required <= 0 || required > 65536)
            throw new Win32Exception(error, "Windows could not size the CI process token information.");
        IntPtr information = Marshal.AllocHGlobal(required);
        try
        {
            if (!GetTokenInformation(token, informationClass, information, required, out required))
                throw new Win32Exception(Marshal.GetLastWin32Error(), "Windows could not read the CI process token information.");
            return information;
        }
        catch { Marshal.FreeHGlobal(information); throw; }
    }

    public static void UseCurrentUserOwner()
    {
        SafeAccessTokenHandle token;
        // GetCurrentProcess is a pseudo-handle to this PowerShell process only.
        // Never open a parent process or enable any privilege.
        if (!OpenProcessToken(GetCurrentProcess(), TokenQuery | TokenAdjustDefault, out token))
        {
            int error = Marshal.GetLastWin32Error();
            if (token != null) token.Dispose();
            throw new Win32Exception(error, "Windows could not open the CI shell's own process token.");
        }
        using (token)
        {
            IntPtr user = IntPtr.Zero, owner = IntPtr.Zero, confirmed = IntPtr.Zero;
            try
            {
                user = ReadInformation(token, TokenUser);
                IntPtr userSid = Marshal.ReadIntPtr(user);
                SecurityIdentifier expected = new SecurityIdentifier(userSid);
                owner = Marshal.AllocHGlobal(IntPtr.Size);
                Marshal.WriteIntPtr(owner, userSid);
                if (!SetTokenInformation(token, TokenOwner, owner, IntPtr.Size))
                    throw new Win32Exception(Marshal.GetLastWin32Error(), "Windows could not set the CI shell's default owner to its user SID.");
                confirmed = ReadInformation(token, TokenOwner);
                if (!expected.Equals(new SecurityIdentifier(Marshal.ReadIntPtr(confirmed))))
                    throw new InvalidOperationException("The CI shell's default owner did not match its user SID.");
            }
            finally
            {
                if (confirmed != IntPtr.Zero) Marshal.FreeHGlobal(confirmed);
                if (owner != IntPtr.Zero) Marshal.FreeHGlobal(owner);
                if (user != IntPtr.Zero) Marshal.FreeHGlobal(user);
            }
        }
    }
}
'@
}

[StudioCiTokenOwner]::UseCurrentUserOwner()
if ($Check) {
    exit [StudioCiTokenOwner]::RunCheck((Get-Command node.exe).Source, $PWD.Path, $Check)
}
