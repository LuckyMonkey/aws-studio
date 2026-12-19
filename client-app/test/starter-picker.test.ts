import assert from "./support/assert";
import { test } from "node:test";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { catalogChoices, compatibleStarters, promptForStarter } from "../server/starter-picker";
import { inspectInstall, installIfMissing } from "../server/project-install";
import { initializeStarter, projectDestination } from "../server/project-create";
import { studioInstallation, studioRelease } from "../server/project-release";
import { readStarterFiles, readStarterSelection, writeStarterFiles } from "../../scripts/test-project-source.mjs";

const item = { id: "one", name: "One", directory: "one", description: "Example", minimumStudio: "1.0.0", protocol: 1 };
function scratch(t: { after(fn: () => void): void }) {
  const root = realpathSync(mkdtempSync(path.join(tmpdir(), "studio-picker-")));
  t.after(() => rmSync(root, { force: true, recursive: true }));
  return root;
}

test("only compatible catalog entries are shown and unsafe or ambiguous entries fail", () => {
  assert.deepEqual(compatibleStarters({ starters: [item,
    { ...item, id: "next", directory: "two", minimumStudio: "99.0.0" },
    { ...item, id: "other", directory: "three", protocol: 2 },
  ] }), [item]);
  for (const starters of [[item, item], [{ ...item, directory: "../outside" }], [{ ...item, name: "\x1b[2J" }]]) {
    assert.throws(() => compatibleStarters({ starters }), /Invalid/);
  }
});

test("a second starter appears at the new commit and a selection stays on its original revision", t => {
  const root = scratch(t);
  const git = (...args: string[]) => execFileSync("git", ["-c", "user.name=Test", "-c", "user.email=test@example.invalid", "-c", "commit.gpgsign=false", ...args], { cwd: root, encoding: "utf8" }).trim();
  git("init", "-q");
  const catalog = (starters: typeof item[]) => {
    writeFileSync(path.join(root, "starters.json"), JSON.stringify({ starters }));
    for (const starter of starters) {
      mkdirSync(path.join(root, starter.directory), { recursive: true });
      writeFileSync(path.join(root, starter.directory, "package.json"), JSON.stringify({ name: starter.id }));
    }
    git("add", ".");
    git("commit", "-qm", "catalog");
    return catalogChoices(root, git("rev-parse", "HEAD"));
  };
  const first = catalog([item]);
  const original = git("rev-parse", "HEAD");
  const next = catalog([{ ...item, id: "renamed" }, { ...item, id: "two", directory: "two" }]);
  assert.equal(next.length, 2);
  assert.equal(first[0]!.commit, original);
  assert.notEqual(next[0]!.commit, original);
  assert.equal(next[1]!.app, "two");
  assert.equal(JSON.parse(first[0]!.files()[0]!.bytes.toString()).name, "one");
  assert.equal(JSON.parse(next[1]!.files()[0]!.bytes.toString()).name, "two");
});

test("picker retries bad input, preserves occupied paths and honours cancellation", async t => {
  const root = scratch(t);
  writeFileSync(path.join(root, "busy"), "keep");
  const answers = ["7", "1", "../unsafe", "busy", root, "my-app", root, "n"];
  const choice = { ...item, app: item.directory, commit: "a".repeat(40), files: () => [] };
  assert.equal(await promptForStarter([choice], async () => answers.shift()!, root), undefined);
  assert.equal(readFileSync(path.join(root, "busy"), "utf8"), "keep");
  assert.equal(existsSync(path.join(root, "my-app")), false);
  assert.throws(() => projectDestination(path.join(studioInstallation, "nested")), /outside/);
  const defaults = ["", "", ".", ""];
  const result = await promptForStarter([choice], async () => defaults.shift()!, root);
  assert.equal(result?.target, path.join(root, "my-app"));
});

test("a creation path asks only for the starter and keeps the given directory and name", async t => {
  const root = scratch(t);
  const one = { ...item, app: item.directory, commit: "a".repeat(40), files: () => [] };
  const two = { ...one, id: "two", name: "Two", directory: "two", app: "two" };
  const answers = ["9", "2", ""];
  const result = await promptForStarter([one, two], async () => answers.shift()!, root, { directory: path.join(root, "orders") });
  assert.deepEqual(answers, []);
  assert.equal(result?.target, path.join(root, "orders"));
  assert.equal(result?.name, "orders");
  assert.equal(result?.selected.app, "two");
  const named = ["", ""];
  const custom = await promptForStarter([one], async () => named.shift()!, root, { directory: path.join(root, "app-dir"), name: "custom-app" });
  assert.equal(custom?.target, path.join(root, "app-dir"));
  assert.equal(custom?.name, "custom-app");
  const declined = ["1", "n"];
  assert.equal(await promptForStarter([one], async () => declined.shift()!, root, { directory: path.join(root, "kept") }), undefined);
  assert.equal(existsSync(path.join(root, "kept")), false);
});

test("creation records the exact origin and initializes review only in the new copy", t => {
  const root = scratch(t);
  const origin = readStarterSelection();
  writeStarterFiles(root, readStarterFiles(origin));
  const ledger = path.join(root, "graphql-chain.review.json");
  writeFileSync(ledger, '{"proofs":{"api":"another app"}}');
  assert.equal(initializeStarter(root, origin), true);
  const pin = JSON.parse(readFileSync(path.join(root, "package-lock.json"), "utf8")).packages["node_modules/aws-studio"];
  const metadata = JSON.parse(readFileSync(path.join(root, "aws-studio.starter.json"), "utf8"));
  assert.deepEqual(metadata, { version: 1, repository: "https://github.com/drmatt13/aws-studio-starter-projects.git",
    commit: origin.commit, directory: origin.app, studioVersion: studioRelease, frameworkVersion: pin.version, frameworkIntegrity: pin.integrity });
  assert.deepEqual(JSON.parse(readFileSync(ledger, "utf8")), {
    version: 3, client: null, prisma: null, bindings: { api: null, client: null }, proofs: {},
  });
  writeFileSync(ledger, "developer review");
  assert.throws(() => initializeStarter(root, origin), /EEXIST/);
  assert.equal(readFileSync(ledger, "utf8"), "developer review");
  assert.throws(() => initializeStarter(root, { ...origin, commit: "main" }), /Invalid starter origin/);
});

test("first install validates the archive, preserves partial installs and defers to recovery", async t => {
  const root = scratch(t);
  writeStarterFiles(root, readStarterFiles(readStarterSelection()));
  assert.doesNotThrow(() => inspectInstall(root));
  const lock = path.join(root, "package-lock.json");
  const data = JSON.parse(readFileSync(lock, "utf8"));
  data.packages["node_modules/aws-studio"].integrity = "sha512-invalid";
  writeFileSync(lock, JSON.stringify(data));
  await assert.rejects(installIfMissing(root, () => { throw new Error("recovery"); }), /recovery/);
  await assert.rejects(installIfMissing(root, () => {}), /integrity/);
  const claim = path.join(root, ".cache/framework-studio/first-install.lock");
  assert.equal(existsSync(claim), false);
  writeFileSync(claim, "");
  await assert.rejects(installIfMissing(root, () => {}), /in progress/);
  rmSync(claim);
  mkdirSync(path.join(root, "node_modules"));
  const sentinel = path.join(root, "node_modules", "sentinel");
  writeFileSync(sentinel, "keep");
  await installIfMissing(root, () => {});
  assert.equal(readFileSync(sentinel, "utf8"), "keep");
});
