import { spawnSync } from "node:child_process";
import path from "node:path";
import { MessageChannel, receiveMessageOnPort, Worker, type MessagePort } from "node:worker_threads";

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
const LOOP = String.raw`$ErrorActionPreference = 'Stop'; $env:PSModulePath = [IO.Path]::Combine($PSHOME, 'Modules');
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
    worker = new Worker(WORKER, { eval: true, workerData: { port: channel.port2, signal, executable, args: [...args] }, transferList: [channel.port2] });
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

export function windowsPowerShellExecutable(): string {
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
export function runWindowsPowerShell(script: string, timeoutMs: number): string | undefined {
  if (host === undefined || host?.alive === false) host = createLineHost(windowsPowerShellExecutable(), ["-NoLogo", "-NoProfile", "-NonInteractive", "-EncodedCommand", Buffer.from(LOOP, "utf16le").toString("base64")]) ?? null;
  return host ? host.run(script, timeoutMs) : separateProcess(script, timeoutMs);
}
