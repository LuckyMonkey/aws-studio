import assert from "./support/assert";
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import { test, type TestContext } from "node:test";
import { withCapturedFramework } from "../server/graphql-chain/captured-framework";

function fixture(t: TestContext) {
  const base = realpathSync(mkdtempSync(path.join(tmpdir(), "studio-framework-peer-")));
  const root = path.join(base, "source"), cwd = path.join(base, "capture");
  t.after(() => rmSync(base, { recursive: true, force: true }));
  const modules = path.join(root, "node_modules"), framework = path.join(modules, "aws-studio"), copy = path.join(cwd, "node_modules", "aws-studio");
  const nested = path.join(framework, "node_modules", "nested");
  mkdirSync(nested, { recursive: true });
  writeFileSync(path.join(nested, "index.js"), "module.exports = 'nested';");
  writeFileSync(path.join(framework, "index.js"), "module.exports = [require('@repo/framework-generated'), require('nested')];");
  for (const target of [root, cwd]) {
    const peer = path.join(target, "packages", "generated"), scope = path.join(target, "node_modules", "@repo");
    mkdirSync(peer, { recursive: true }); mkdirSync(scope, { recursive: true });
    writeFileSync(path.join(peer, "index.js"), `module.exports = ${JSON.stringify(target === root ? "live" : "captured")};`);
    symlinkSync(peer, path.join(scope, "framework-generated"), "junction");
  }
  symlinkSync(framework, copy, "junction");
  const options = { cwd, readPaths: [modules], readOnlyCwd: true, signal: new AbortController().signal };
  return { base, root, framework, copy, nested, options };
}

test("a captured framework resolves the private workspace peer, including from nested package links", async t => {
  const f = fixture(t);
  symlinkSync(path.join(f.root, "packages", "generated"), path.join(f.nested, "peer"), "junction");
  const value = await withCapturedFramework(f.root, f.options, async () => {
    assert.equal(lstatSync(f.copy).isDirectory(), true);
    assert.equal(realpathSync(path.join(f.copy, "node_modules", "nested", "peer")), path.join(f.options.cwd, "packages", "generated"));
    return createRequire(path.join(f.copy, "package.json"))("./index.js");
  });
  assert.deepEqual(value, ["captured", "nested"]);
  assert.equal(lstatSync(f.framework).isDirectory(), true);
});

test("a capture rejects an escaping package link and never invokes the worker", async t => {
  const f = fixture(t);
  const outside = path.join(f.base, "outside"); mkdirSync(outside);
  symlinkSync(outside, path.join(f.nested, "bad-link"), "junction");
  await assert.rejects(withCapturedFramework(f.root, f.options, async () => assert.fail("Unexpected worker")), /leaves the project/);
  assert.equal(existsSync(outside), true);
});

test("an altered physical framework cannot publish a worker result", async t => {
  const f = fixture(t), original = readFileSync(path.join(f.framework, "index.js"), "utf8");
  await assert.rejects(withCapturedFramework(f.root, f.options, async () => {
    writeFileSync(path.join(f.copy, "index.js"), "changed during check");
    return "would pass";
  }), /file changed/);
  assert.equal(readFileSync(path.join(f.framework, "index.js"), "utf8"), original);
});
