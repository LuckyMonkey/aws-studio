import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import reviewed from "./reviewed-skips.json" with { type: "json" };

test("release checks distinguish host exclusions from missing coverage", t => {
  const dir = mkdtempSync(path.join(tmpdir(), "reporter fixture-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, "fixture.mjs");
  const reporter = new URL("./required-tests.mjs", import.meta.url);
  const env = { ...process.env };
  delete env.NODE_TEST_CONTEXT;
  function check(source, expected, live = false) {
    writeFileSync(file, 'import test from "node:test";\n' + source);
    const result = spawnSync(process.execPath, ["--test", "--test-reporter=" + reporter.href, file], {
      env: { ...env, FRAMEWORK_LOCAL_DATABASE_TEST: live ? "1" : "0" }, encoding: "utf8",
    });
    assert.equal(result.status, expected, result.stderr || result.stdout);
    if (expected) assert.match(result.stdout, /Unexpected skipped|Missing required/);
  }
  const pass = 'test("executed", () => {});';
  const skipped = name => pass + "test.skip(" + JSON.stringify(name) + ", () => {});";
  const win = process.platform === "win32";
  check(skipped(reviewed.windowsOnly[0]), win ? 1 : 0);
  check(skipped(reviewed.posixOnly[0]), win ? 0 : 1);
  check(skipped("unreviewed"), 1);
  check(pass + 'test.todo("pending");', 1);
  check("", 1);
  check(pass, 1, true);
  check(reviewed.liveDatabase.map(name => "test(" + JSON.stringify(name) + ", () => {});").join(""), 0, true);
});
