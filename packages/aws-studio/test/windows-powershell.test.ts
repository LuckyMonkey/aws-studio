import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { createLineHost } from "../cli/windows-security";

// A stand-in for the Windows PowerShell loop that speaks the same line protocol.
const FAKE = String.raw`
const { createInterface } = require("node:readline");
const lines = createInterface({ input: process.stdin });
const send = text => process.stdout.write(text + "\n");
lines.on("line", line => {
  const script = Buffer.from(line, "base64").toString("utf8");
  const [command, ...rest] = script.split(":"), value = rest.join(":");
  if (command === "echo") send("1" + Buffer.from(value + "\n").toString("base64"));
  else if (command === "pid") send("1" + Buffer.from(String(process.pid)).toString("base64"));
  else if (command === "fail") send("0");
  else if (command === "exit") process.exit(3);
  else if (command === "slow") setTimeout(() => send("1" + Buffer.from("late").toString("base64")), Number(value));
  else if (command === "flood") send("1" + "A".repeat(5 * 1024 * 1024));
  // "hang" never replies.
});
`;

function host(t: test.TestContext) {
  const directory = mkdtempSync(path.join(tmpdir(), "studio-line-host-"));
  const script = path.join(directory, "fake.cjs");
  writeFileSync(script, FAKE);
  const line = createLineHost(process.execPath, [script]);
  assert.ok(line, "worker threads are available");
  t.after(() => { line.stop(); rmSync(directory, { recursive: true, force: true }); });
  return line;
}

test("the pre-install Windows probe loads in plain Node and its permission worker isolates caller preload hooks", () => {
  // The real probe runs before npm ci. A worker inheriting a caller's loader
  // would need to initialize it while the calling thread waits synchronously.
  const preload = 'import { isMainThread } from "node:worker_threads"; if (!isMainThread) throw Error("unexpected worker preload");';
  const script = `
    import { assertWindowsUserContext, createLineHost } from "./windows-security.ts";
    if (typeof assertWindowsUserContext !== "function") throw Error("missing installer probe");
    const line = createLineHost(process.execPath, ["-e", ${JSON.stringify(FAKE)}]);
    try {
      if (line?.run("echo:ready", 5000) !== "ready") throw Error("permission worker failed to start");
    } finally { line?.stop(); }
  `;
  const result = spawnSync(process.execPath, [
    "--import", "data:text/javascript," + encodeURIComponent(preload), "--input-type=module", "-e", script,
  ], { cwd: path.resolve(__dirname, "../cli"), encoding: "utf8", windowsHide: true, timeout: 10_000 });
  assert.equal(result.status, 0, result.error?.message ?? result.stderr);
});

test("one long-lived process answers synchronous requests in order with trimmed output", t => {
  const line = host(t);
  const pid = line.run("pid", 10_000);
  assert.match(pid ?? "", /^\d+$/);
  assert.equal(line.run("echo:first line", 10_000), "first line");
  assert.equal(line.run("echo:snowman ☃ and quotes \" '", 10_000), "snowman ☃ and quotes \" '");
  assert.equal(line.run("pid", 10_000), pid, "no process is started per request");
});

test("a failed request returns undefined and the next request still runs", t => {
  const line = host(t);
  assert.equal(line.run("fail", 10_000), undefined);
  assert.equal(line.run("echo:after failure", 10_000), "after failure");
});

test("a timed-out request stops the process, discards its late reply and restarts for the next request", t => {
  const line = host(t);
  const first = line.run("pid", 10_000);
  const started = Date.now();
  assert.equal(line.run("hang", 300), undefined);
  assert.ok(Date.now() - started < 5_000, "the timeout bounds the wait");
  assert.equal(line.run("slow:600", 200), undefined);
  assert.equal(line.run("echo:fresh", 10_000), "fresh", "a late reply never answers a later request");
  const second = line.run("pid", 10_000);
  assert.match(second ?? "", /^\d+$/);
  assert.notEqual(second, first);
});

test("process exit and oversized output fail only the current request", t => {
  const line = host(t);
  assert.equal(line.run("exit", 10_000), undefined);
  assert.equal(line.run("echo:restarted", 10_000), "restarted");
  assert.equal(line.run("flood", 10_000), undefined);
  assert.equal(line.run("echo:bounded", 10_000), "bounded");
});

test("a stopped host refuses requests instead of hanging", t => {
  const line = host(t);
  assert.equal(line.run("echo:ready", 10_000), "ready");
  line.stop();
  assert.equal(line.alive, false);
  assert.equal(line.run("echo:after stop", 10_000), undefined);
});
