import assert from "node:assert/strict";
import { appendFileSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { projectToolchainEnv } from "../packages/aws-studio/cli/project-node.mjs";
import { readStarterFiles, readStarterSelection, writeStarterFiles } from "./test-project-source.mjs";
import { protectedTree } from "./qualification-evidence.mjs";

export function historicalStarters() {
  const { root } = readStarterSelection();
  const entries = JSON.parse(readFileSync(new URL("./supported-starters.json", import.meta.url), "utf8"));
  assert.ok(Array.isArray(entries) && entries.length, "A release requires a retained application baseline.");
  const seen = new Set();
  return entries.map(entry => {
    assert.match(entry.commit, /^[0-9a-f]{40}$/);
    assert.match(entry.app, /^[a-z][a-z0-9-]*$/);
    assert.match(entry.release, /^\d+\.\d+\.\d+$/);
    const id = entry.release + "-" + entry.app;
    assert.ok(!seen.has(id), "Duplicate compatibility baseline");
    seen.add(id);
    return { ...entry, id, root };
  });
}

/** Use the historical project's own archive and dependencies. Never prepare a
 * development fixture here, since that substitutes the candidate framework. */
export function qualifyHistoricalApps({ evidence, projectNode, studioRuntime, launcher, studioEnv, toolchain, run, record }) {
  for (const entry of historicalStarters()) {
    const root = path.join(evidence, entry.id);
    writeStarterFiles(root, readStarterFiles(entry));
    const read = file => JSON.parse(readFileSync(path.join(root, file), "utf8"));
    const pin = read("package-lock.json").packages["node_modules/aws-studio"];
    assert.equal(pin.version, entry.frameworkVersion);
    assert.equal(pin.integrity, entry.frameworkIntegrity);
    const runtime = toolchain(entry.id, root, projectNode);
    run("install retained " + entry.id, runtime.node, [runtime.npm, "ci", "--offline", "--no-audit", "--no-fund"],
      root, projectToolchainEnv(runtime, studioEnv));
    assert.equal(read("node_modules/aws-studio/package.json").version, pin.version);
    // Simulate an existing checkout with both a dirty tracked file and new source.
    const git = (...args) => run("historical app " + args[0], "git", args, root);
    git("init", "-q");
    git("add", "--all");
    git("-c", "user.name=Qualification", "-c", "user.email=test@example.invalid", "-c", "commit.gpgsign=false", "commit", "-qm", "Baseline");
    appendFileSync(path.join(root, "framework.config.ts"), '\nimport "./local-qualification";\n');
    writeFileSync(path.join(root, "local-qualification.ts"),
      'if (process.versions.node !== ' + JSON.stringify(runtime.version) + ') throw new Error("wrong application runtime");\n', { flag: "wx" });
    const dirty = git("status", "--porcelain");
    assert.match(dirty, /framework\.config\.ts/);
    assert.match(dirty, /local-qualification\.ts/);
    const before = protectedTree(root);
    const snapshot = JSON.parse(run("open customized " + entry.id, studioRuntime.node,
      [launcher, "--project", root, "--print"], evidence, studioEnv));
    assert.equal(snapshot.repositoryRoot, root);
    for (const mode of ["dev", "prod"]) assert.equal(snapshot.models[mode].status, "ok", JSON.stringify(snapshot.models[mode].diagnostics));
    assert.deepEqual(protectedTree(root), before, "Opening an older app must preserve its sources, receipts and installed tree.");
    assert.equal(git("status", "--porcelain"), dirty);
    if (entry.release === "1.0.0") assert.ok(!existsSync(path.join(root, "aws-studio.starter.json")));
    record("historical application preserved", { baseline: entry.id, commit: entry.commit, framework: pin.version, before });
  }
}
