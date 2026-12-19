// The installer imports this policy file directly before dependencies are
// installed. Keep its startup probe and permission helper free of local imports.
import { lstatSync } from "node:fs";
import { spawnSync } from "node:child_process";
import path from "node:path";
import { MessageChannel, receiveMessageOnPort, Worker, type MessagePort } from "node:worker_threads";

let cachedUserSid: string | undefined;

/** Refuse unsupported tokens before Studio creates private state or evaluates source. */
export function assertWindowsUserContext(): void {
  if (process.platform !== "win32") return;
  const result = JSON.parse(tokenProbe("$identity = [Security.Principal.WindowsIdentity]::GetCurrent(); [ordered]@{ user = $identity.User.Value; owner = $identity.Owner.Value; elevated = (New-Object Security.Principal.WindowsPrincipal($identity)).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator) } | ConvertTo-Json -Compress")) as { user?: unknown; owner?: unknown; elevated?: unknown };
  if (typeof result.user !== "string" || !/^S-1-(?:\d+-)+\d+$/.test(result.user) || result.owner !== result.user || result.elevated !== false) {
    throw new Error('Studio requires an unelevated Windows terminal with current-user file ownership. Close this terminal, open PowerShell or Windows Terminal normally (do not choose "Run as administrator"), then run npm run studio from the checkout. Preserve existing private and recovery state.');
  }
  cachedUserSid = result.user;
}

/** Current token identity, independent of Studio or environment usernames. */
export function currentUserSid(): string {
  if (process.platform !== "win32") throw new Error("Windows identity is unavailable on this platform.");
  if (!cachedUserSid) {
    const sid = tokenProbe("$identity = [Security.Principal.WindowsIdentity]::GetCurrent(); if ($identity.Owner.Value -ne $identity.User.Value) { throw 'The token default owner must be the current user' }; $identity.User.Value");
    if (!/^S-1-(?:\d+-)+\d+$/.test(sid)) throw new Error("The Windows user SID could not be verified.");
    cachedUserSid = sid;
  }
  return cachedUserSid;
}

/**
 * Run before any cmdlet. Without PSModulePath, Windows PowerShell spends about
 * 12 seconds discovering modules, and an inherited path can load a module that
 * shadows a system cmdlet. Discovery is limited to the installed system modules.
 */
export const WINDOWS_POWERSHELL_PREAMBLE = "$ErrorActionPreference = 'Stop'; $env:PSModulePath = [IO.Path]::Combine($PSHOME, 'Modules');";

// Startup validates the current token in a fresh process before a worker
// can load. Only repeated filesystem checks need a persistent helper.
function tokenProbe(script: string): string {
  return checkedOutput(separateProcess(`${WINDOWS_POWERSHELL_PREAMBLE} ${script}`, 10_000));
}

function powershell(script: string): string {
  return checkedOutput(runWindowsPowerShell(`${WINDOWS_POWERSHELL_PREAMBLE} ${script}`, 10_000));
}

function checkedOutput(output: string | undefined): string {
  if (output === undefined) throw new Error("Windows could not verify private Studio filesystem permissions. Use a local NTFS directory owned by this user and run Studio from an unelevated terminal.");
  return output;
}

function literal(value: string): string { return `[Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('${Buffer.from(value).toString("base64")}'))`; }

// Mutators verify the resulting native ACL in the same process. Never cache an
// authorization decision: changing a DACL does not change the path's inode.
const privatePathCheck = `function Assert-PrivatePath($file, $directory) {
  if (([IO.File]::GetAttributes($file) -band [IO.FileAttributes]::ReparsePoint) -ne 0) { throw 'Linked path' };
  $acl = if ($directory) { [IO.Directory]::GetAccessControl($file) } else { [IO.File]::GetAccessControl($file) };
  if ($acl.GetOwner([Security.Principal.SecurityIdentifier]).Value -ne $sid) { throw 'Unexpected owner' };
  $allowed = $false;
  foreach ($rule in $acl.GetAccessRules($true, $true, [Security.Principal.SecurityIdentifier])) {
    if ($rule.AccessControlType -eq 'Allow') {
      if ($rule.IdentityReference.Value -eq $sid) { $allowed = $true }
      elseif ($rule.IdentityReference.Value -ne 'S-1-5-18') { throw 'Shared private path' }
    }
  };
  if (-not $allowed) { throw 'Private DACL required' }
}`;

export function assertWindowsOwnedPath(file: string, requireWritable = false): void {
  const stat = lstatSync(file);
  if (!stat.isFile() || stat.isSymbolicLink() || stat.nlink !== 1) throw new Error("Only regular unlinked files can be edited by Studio.");
  powershell(`$file = ${literal(file)}; if (([IO.File]::GetAttributes($file) -band [IO.FileAttributes]::ReparsePoint) -ne 0 -or [IO.File]::GetAccessControl($file).GetOwner([Security.Principal.SecurityIdentifier]).Value -ne '${currentUserSid()}') { throw 'Unexpected owner or linked file' }; ${requireWritable ? "[IO.File]::Open($file, [IO.FileMode]::Open, [IO.FileAccess]::Write, [IO.FileShare]::ReadWrite -bor [IO.FileShare]::Delete).Dispose()" : ""}`);
}

/** Windows mode bits do not describe an ACL. Validate the real owner and every allow ACE. */
export function assertWindowsPrivatePath(file: string): void {
  assertWindowsPrivatePaths([file]);
}

/** Validate one immutable release/state group with one native ACL query. */
export function assertWindowsPrivatePaths(files: readonly string[]): void {
  const entries = files.map(file => {
    const stat = lstatSync(file);
    if (stat.isSymbolicLink() || (!stat.isDirectory() && !stat.isFile()) || stat.isFile() && stat.nlink !== 1) throw new Error("Private paths cannot be links or special files.");
    return { file, directory: stat.isDirectory() };
  });
  if (!entries.length) return;
  const sid = currentUserSid();
  powershell(`$sid = '${sid}'; ${privatePathCheck}; $entries = ConvertFrom-Json -InputObject (${literal(JSON.stringify(entries))}); foreach ($entry in $entries) { Assert-PrivatePath $entry.file $entry.directory }`);
}

/** Create with a protected DACL atomically, before any authentication material is written. */
export function ensureWindowsPrivateDirectory(directory: string): void {
  const sid = currentUserSid();
  powershell(`$sid = '${sid}'; ${privatePathCheck}; $directory = ${literal(directory)}; if (-not [IO.Directory]::Exists($directory)) { $owner = New-Object Security.Principal.SecurityIdentifier($sid); $acl = New-Object Security.AccessControl.DirectorySecurity; $acl.SetOwner($owner); $acl.SetAccessRuleProtection($true, $false); $acl.AddAccessRule((New-Object Security.AccessControl.FileSystemAccessRule($owner, 'FullControl', 'ContainerInherit,ObjectInherit', 'None', 'Allow'))); [void][IO.Directory]::CreateDirectory($directory, $acl) }; Assert-PrivatePath $directory $true`);
}

/** Upgrade existing current-user state without replacing its contents or recovery records. */
export function restrictWindowsOwnedPath(file: string): void {
  restrictWindowsOwnedPaths([file]);
}

/** Restrict related app-owned state with one native invocation, preserving its bytes. */
export function restrictWindowsOwnedPaths(files: readonly string[]): void {
  const entries = files.map(file => {
    const stat = lstatSync(file);
    if (stat.isSymbolicLink() || (!stat.isFile() && !stat.isDirectory()) || stat.isFile() && stat.nlink !== 1) throw new Error("Only regular unlinked Studio state can have its Windows permissions restricted.");
    return { file, directory: stat.isDirectory() };
  });
  if (!entries.length) return;
  const sid = currentUserSid();
  powershell(`$sid = '${sid}'; ${privatePathCheck}; $entries = ConvertFrom-Json -InputObject (${literal(JSON.stringify(entries))}); foreach ($entry in $entries) {
    $file = $entry.file;
    if (([IO.File]::GetAttributes($file) -band [IO.FileAttributes]::ReparsePoint) -ne 0) { throw 'Linked path' };
    $previous = if ($entry.directory) { [IO.Directory]::GetAccessControl($file) } else { [IO.File]::GetAccessControl($file) };
    if ($previous.GetOwner([Security.Principal.SecurityIdentifier]).Value -ne $sid) { throw 'Unexpected owner' };
    $owner = New-Object Security.Principal.SecurityIdentifier($sid);
    $acl = if ($entry.directory) { New-Object Security.AccessControl.DirectorySecurity } else { New-Object Security.AccessControl.FileSecurity };
    $acl.SetAccessRuleProtection($true, $false);
    $rule = if ($entry.directory) { New-Object Security.AccessControl.FileSystemAccessRule($owner, 'FullControl', 'ContainerInherit,ObjectInherit', 'None', 'Allow') } else { New-Object Security.AccessControl.FileSystemAccessRule($owner, 'FullControl', 'Allow') };
    $acl.AddAccessRule($rule);
    if ($entry.directory) { [IO.Directory]::SetAccessControl($file, $acl) } else { [IO.File]::SetAccessControl($file, $acl) };
    Assert-PrivatePath $file $entry.directory
  }`);
}

/** Preserve an existing file's Windows owner, group and DACL across atomic replacement. */
export function captureWindowsSecurityDescriptor(file: string): string {
  const stat = lstatSync(file);
  if (!stat.isFile() || stat.isSymbolicLink() || stat.nlink !== 1) throw new Error("Only regular unlinked files have replaceable Windows security descriptors.");
  return powershell(`$acl = [IO.File]::GetAccessControl((${literal(file)})); $acl.GetSecurityDescriptorSddlForm([Security.AccessControl.AccessControlSections]::Access -bor [Security.AccessControl.AccessControlSections]::Owner -bor [Security.AccessControl.AccessControlSections]::Group)`);
}

export function applyWindowsSecurityDescriptor(file: string, descriptor: string): void {
  const stat = lstatSync(file);
  if (!stat.isFile() || stat.isSymbolicLink() || stat.nlink !== 1) throw new Error("Only regular unlinked files have replaceable Windows security descriptors.");
  // File.SetAccessControl re-derives inherited entries and marks the DACL
  // auto-inherited (D:AI), so the replacement would differ from the original.
  // SetFileSecurityW writes the captured owner, group and DACL exactly.
  powershell(`$file = ${literal(file)}; $expected = ${literal(descriptor)};
    if (-not ('StudioExactFileSecurity' -as [type])) { Add-Type -TypeDefinition 'using System; using System.Runtime.InteropServices; public static class StudioExactFileSecurity { [DllImport("advapi32.dll", CharSet = CharSet.Unicode, SetLastError = true)] public static extern bool SetFileSecurityW(string name, int information, byte[] descriptor); }' };
    $raw = New-Object Security.AccessControl.RawSecurityDescriptor($expected);
    $bytes = New-Object byte[] $raw.BinaryLength; $raw.GetBinaryForm($bytes, 0);
    if (-not [StudioExactFileSecurity]::SetFileSecurityW($file, 7, $bytes)) { throw (New-Object ComponentModel.Win32Exception([Runtime.InteropServices.Marshal]::GetLastWin32Error())) };
    $sections = [Security.AccessControl.AccessControlSections]::Access -bor [Security.AccessControl.AccessControlSections]::Owner -bor [Security.AccessControl.AccessControlSections]::Group;
    $actual = [IO.File]::GetAccessControl($file).GetSecurityDescriptorSddlForm($sections);
    # Compare canonical SDDL: the same descriptor may be written with numeric or named rights.
    if ($actual -ne $raw.GetSddlForm($sections)) { throw 'The replacement security descriptor differs from the original' }`);
}

/**
 * Synchronous Windows PowerShell checks without starting powershell.exe for each one.
 *
 * Starting Windows PowerShell costs about half a second, and private-state code
 * checks native ACLs before most reads and writes. One long-lived process per
 * thread runs each script as a fresh script block, so no check result is reused.
 * The caller blocks on a worker thread that owns the process. A failed, timed-out
 * or unavailable helper fails the call exactly as a failed separate process does.
 */

// Each request is one base64 line. The reply is "1" plus base64 output, or "0".
// Module discovery is pinned before anything else runs, and the loop itself uses
// no cmdlets. Every script block runs in its own child scope with terminating errors.
const LOOP = String.raw`${WINDOWS_POWERSHELL_PREAMBLE}
$utf8 = [Text.UTF8Encoding]::new($false);
$reader = [IO.StreamReader]::new([Console]::OpenStandardInput(), $utf8);
$writer = [IO.StreamWriter]::new([Console]::OpenStandardOutput(), $utf8);
while ($true) {
  $line = $reader.ReadLine();
  if ($null -eq $line) { break };
  try {
    $block = [ScriptBlock]::Create($utf8.GetString([Convert]::FromBase64String($line)));
    $parts = foreach ($item in @(& $block)) { [string]$item };
    $writer.WriteLine('1' + [Convert]::ToBase64String($utf8.GetBytes((@($parts) -join [Environment]::NewLine))));
  } catch { $writer.WriteLine('0') };
  $writer.Flush();
}`;

const WORKER = String.raw`
const { workerData } = require("node:worker_threads");
const { spawn } = require("node:child_process");
const { port, signal, executable, args } = workerData;
const LIMIT = 4 * 1024 * 1024;
let child, buffer = "", current;
const reply = message => { current = undefined; port.postMessage(message); Atomics.add(signal, 0, 1); Atomics.notify(signal, 0); };
const stop = () => { const running = child; child = undefined; buffer = ""; current = undefined; if (running) try { running.kill(); } catch {} };
const start = () => {
  const running = spawn(executable, args, { shell: false, windowsHide: true, stdio: ["pipe", "pipe", "ignore"] });
  child = running;
  const gone = () => { if (running !== child) return; child = undefined; buffer = ""; if (current !== undefined) reply({ id: current, ok: false }); };
  running.on("error", gone); running.on("exit", gone); running.stdin.on("error", gone);
  running.stdout.setEncoding("utf8");
  running.stdout.on("data", chunk => {
    if (running !== child) return;
    buffer += chunk;
    if (buffer.length > LIMIT) { const id = current; stop(); if (id !== undefined) reply({ id, ok: false }); return; }
    for (let index = buffer.indexOf("\n"); index >= 0; index = buffer.indexOf("\n")) {
      const line = buffer.slice(0, index).replace(/\r$/, ""); buffer = buffer.slice(index + 1);
      if (current === undefined) continue;
      reply(line[0] === "1" ? { id: current, ok: true, output: Buffer.from(line.slice(1), "base64").toString("utf8") } : { id: current, ok: false });
    }
  });
};
port.on("message", message => {
  if (message.stop) { stop(); return; }
  current = message.id;
  if (!child) start();
  child.stdin.write(Buffer.from(message.script, "utf8").toString("base64") + "\n");
});
`;

export interface LineHost {
  /** The request's output, or undefined when it failed, timed out or could not run. */
  run(script: string, timeoutMs: number): string | undefined;
  stop(): void;
  readonly alive: boolean;
}

/**
 * A synchronous request/reply channel to one long-lived process that speaks the
 * line protocol above. Undefined when worker threads are unavailable.
 */
export function createLineHost(executable: string, args: readonly string[]): LineHost | undefined {
  let worker: Worker, port: MessagePort, signal: Int32Array, alive = true, sequence = 0;
  try {
    const channel = new MessageChannel();
    port = channel.port1;
    signal = new Int32Array(new SharedArrayBuffer(4));
    // This worker runs only built-ins. Replaying the caller's --import
    // hooks here can stall startup while the caller is blocked in Atomics.wait.
    worker = new Worker(WORKER, { eval: true, execArgv: [], workerData: { port: channel.port2, signal, executable, args: [...args] }, transferList: [channel.port2] });
  } catch {
    return undefined;
  }
  // Neither the helper nor its process keeps Studio or a CLI alive.
  worker.unref();
  port.unref();
  const lost = () => { alive = false; };
  worker.on("error", lost);
  worker.on("exit", lost);
  return {
    get alive() { return alive; },
    run(script, timeoutMs) {
      if (!alive) return undefined;
      const id = ++sequence, deadline = Date.now() + timeoutMs;
      let observed = Atomics.load(signal, 0);
      port.postMessage({ id, script });
      for (;;) {
        for (let received = receiveMessageOnPort(port); received; received = receiveMessageOnPort(port)) {
          // A reply for an earlier timed-out request is discarded.
          const reply = received.message as { id: number; ok: boolean; output?: string };
          if (reply.id === id) return reply.ok ? String(reply.output ?? "").trim() : undefined;
        }
        const remaining = deadline - Date.now();
        if (remaining <= 0 || !alive) {
          port.postMessage({ stop: true });
          return undefined;
        }
        Atomics.wait(signal, 0, observed, Math.min(remaining, 1000));
        observed = Atomics.load(signal, 0);
      }
    },
    stop() {
      alive = false;
      void worker.terminate();
    },
  };
}

function windowsPowerShellExecutable(): string {
  return path.join(process.env.SystemRoot ?? "C:\\Windows", "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
}

let host: LineHost | null | undefined;

function separateProcess(script: string, timeoutMs: number): string | undefined {
  const result = spawnSync(windowsPowerShellExecutable(), ["-NoLogo", "-NoProfile", "-NonInteractive", "-Command", script], {
    encoding: "utf8", windowsHide: true, timeout: timeoutMs, maxBuffer: 64 * 1024,
  });
  return result.error || result.status !== 0 || result.signal ? undefined : result.stdout.trim();
}

/** The script's trimmed output, or undefined when it threw, timed out or could not run. */
function runWindowsPowerShell(script: string, timeoutMs: number): string | undefined {
  if (host === undefined || host?.alive === false) host = createLineHost(windowsPowerShellExecutable(), ["-NoLogo", "-NoProfile", "-NonInteractive", "-EncodedCommand", Buffer.from(LOOP, "utf16le").toString("base64")]) ?? null;
  return host ? host.run(script, timeoutMs) : separateProcess(script, timeoutMs);
}
