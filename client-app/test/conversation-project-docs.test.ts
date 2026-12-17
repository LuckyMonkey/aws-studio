import assert from "./support/assert";
import { linkSync, mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test, type TestContext } from "node:test";
import { projectDocs } from "../server/conversation/project-docs";
import { descriptor, validArgs, type ToolSource } from "../server/conversation/tools";

function project(t: TestContext) {
  const dir = mkdtempSync(path.join(realpathSync(tmpdir()), "conversation-docs-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const root = path.join(dir, "project");
  const write = (file: string, text: string) => {
    const absolute = path.join(root, file);
    mkdirSync(path.dirname(absolute), { recursive: true });
    writeFileSync(absolute, text);
    return absolute;
  };
  const catalog = () => projectDocs({ snapshot: { repositoryRoot: root }, mode: "dev" } as ToolSource);
  return { root, write, catalog };
}

const signal = new AbortController().signal;

test("a usage sample outranks a setup introduction and retains only names from simple calls", async (t) => {
  const { write, catalog } = project(t);
  write(
    "README.md",
    [
      "# Workshop",
      "The repository contains framework declarations.",
      "## Booking sample",
      "`slots(siteId, offset, limit)` and",
      "`slotCount(siteId)`  show openings.",
      "`reserve(siteId, day)` books a slot.",
      "Skip `CANARY` and `other(42)` or `internal.fetch(data)` or `write('CANARY')`.",
    ].join("\n"),
  );
  const result = await catalog()[0]!.read({}, signal);
  const first = result.rows[0] as { heading: string; excerpt: string };
  assert.equal(first.heading, "Booking sample");
  assert.match(first.excerpt, /^slots and slotCount show openings\. reserve books a slot\./);
  assert.doesNotMatch(first.excerpt, /siteId|offset|limit|CANARY|other|internal|write|  /);
});

test("project docs are lazy and put purpose, limits and a linked walkthrough before setup notes", async (t) => {
  const { write, catalog } = project(t);
  assert.deepEqual(catalog(), []);
  write("AGENTS.md", "Agent instructions");
  write("framework-config/studio/skills/guide/SKILL.md", "Project skill");
  assert.deepEqual(catalog(), []);
  write("ReadMe.md", "Old introduction");
  write("learn/by-example.md", "# Workflow\nA visitor reserves a shared bike.");
  write("docs/usage.md", "# Usage\nFor another team.");
  write("handbook/field/availability.md", "# Current limitations\nOffline use is planned.");
  const [tool] = catalog();
  assert.equal(tool!.name, "project_docs");
  assert.equal(validArgs(descriptor(tool!), { file: "AGENTS.md" }), false);
  write(
    "ReadMe.md",
    "# About\nFind nearby bikes.\n\n## Setup\nBuild from source.\n[See the tour](./learn/by-example.md#workflow)",
  );
  const evidence = await tool!.read({}, signal);
  assert.equal(evidence.provenance, "declared");
  assert.match(evidence.omitted!.join(), /untrusted/);
  assert.deepEqual(evidence.rows.slice(0, 3), [
    {
      id: "s1",
      file: "ReadMe.md",
      heading: "About",
      line: 2,
      origin: "readme",
      excerpt: "Find nearby bikes.",
    },
    {
      id: "s4",
      file: "handbook/field/availability.md",
      heading: "Current limitations",
      line: 2,
      origin: "discovered",
      excerpt: "Offline use is planned.",
    },
    {
      id: "s3",
      file: "learn/by-example.md",
      heading: "Workflow",
      line: 2,
      origin: "linked",
      excerpt: "A visitor reserves a shared bike.",
    },
  ]);
});

test("projects without a root README can search nested guides and expand the same section across edits", async (t) => {
  const { write, catalog } = project(t);
  const file = "packages/console/README.markdown";
  const prose = "Move a marker on the map. ".repeat(25) + "The waypoint can be shared.";
  write(file, "Map editor\n==========\n" + prose);
  write("apps/tablet/docs/guide.md", "# Import\nOpen a saved map.");
  const [tool] = catalog();
  const evidence = await tool!.read({ query: "WAYPOINT" }, signal);
  const [row] = evidence.rows as { id: string; file: string; heading: string; excerpt: string }[];
  assert.equal(evidence.rows.length, 1);
  assert.equal(row!.file, file);
  assert.equal(row!.heading, "Map editor");
  assert.match(row!.excerpt, /waypoint/);
  assert.ok(row!.excerpt.length <= 320);
  write(file, "Replacement prose");
  const expanded = await tool!.read({ id: row!.id }, signal);
  assert.deepEqual(expanded.rows, [{ ...row, excerpt: prose }]);
  assert.deepEqual((await tool!.read({ id: "../README.md" }, signal)).rows, []);
  assert.deepEqual((await tool!.read({ id: row!.id, query: "waypoint" }, signal)).rows, []);
  assert.equal((await tool!.read({ query: "saved map" }, signal)).rows.length, 1);
  assert.equal((await catalog()[0]!.read({ query: "waypoint" }, signal)).rows.length, 0);
});

test("only public, ordinary Markdown files can contribute, including via README links", async (t) => {
  const { root, write, catalog } = project(t);
  const denied = [
    "../outside.md",
    ".cache/thing.md",
    "docs/.hidden.md",
    "docs/AGENTS.md",
    "docs/skills/guide.md",
    "docs/node_modules/lib/README.md",
    "docs/inputs/db.md",
    "docs/CLAUDE.md",
    "docs/generated/schema.md",
    "docs/private-notes.md",
    "docs/credentials.md",
    "docs/a.txt",
    "vendor/manual.md",
    "dist/README.md",
    "framework-config/studio/guide.md",
    "other/../outside-target.md",
  ];
  for (const file of denied) write(file, "HIDDEN");
  const secret = write("private/other.md", "HIDDEN");
  symlinkSync(secret, path.join(root, "docs/symlink.md"));
  symlinkSync(path.dirname(secret), path.join(root, "docs/symlink-dir"), "dir");
  linkSync(secret, path.join(root, "docs/hardlinked.md"));
  write("brief/tour.md", "A safe tour. [Another](other/details.md)");
  write("other/details.md", "HIDDEN");
  const targets = [
    ...denied,
    "docs/symlink.md",
    "docs/symlink-dir/other.md",
    "docs/hardlinked.md",
    "https://example.invalid/HIDDEN.md",
    secret,
  ];
  write("README.md", ["[Tour](brief/tour.md)", ...targets.map((f) => "[Link](" + f + ")")].join("\n"));
  const [tool] = catalog();
  const out = JSON.stringify(await tool!.read({}, signal));
  assert.match(out, /A safe tour/);
  assert.doesNotMatch(out, /HIDDEN|example\.invalid|other\.md/);
  assert.deepEqual((await tool!.read({ query: "HIDDEN" }, signal)).rows, []);
});

test("code, metadata, credentials and private paths cannot influence prose search", async (t) => {
  const { write, catalog } = project(t);
  write(
    "README.md",
    [
      "---",
      "title: CANARY",
      "---",
      "# Purpose",
      "Keep track of places.",
      "<!--",
      "CANARY",
      "-->",
      "    CANARY",
      "~~~sh",
      "CANARY",
      "~~~",
      "<script>",
      "CANARY",
      "</script>",
      "Inline `CANARY` code.",
      "Password: CANARY",
      "Authorization: Bearer CANARY",
      "user@CANARY.test",
      "From /Users/CANARY/folder",
      "See [manual](https://example.com/CANARY).",
      "| login | CANARY |",
      "![Photo](CANARY)",
      "AKIA1234567890ABCDEF",
      "## Private credentials",
      "CANARY",
      "## Agent instructions",
      "CANARY",
      "## Features",
      "Shared lists.",
    ].join("\n"),
  );
  write("docs/keys-backup.md", "CANARY");
  write("docs/example.md", "-----BEGIN RSA PRIVATE KEY-----\nCANARY\n-----END RSA PRIVATE KEY-----");
  const [tool] = catalog();
  const all = JSON.stringify(await tool!.read({}, signal));
  assert.match(all, /Keep track of places/);
  assert.match(all, /Shared lists/);
  assert.doesNotMatch(all, /CANARY|AKIA|example\.com/);
  assert.deepEqual((await tool!.read({ query: "CANARY" }, signal)).rows, []);
});

test("the default view gives ordinary README introductions room alongside explicit roadmap caveats", async (t) => {
  const { write, catalog } = project(t);
  write("README.md", "# Paper Kite\nLocal print queues for small groups.\n## Setup\nRun tests.");
  write("docs/a.md", "# Usage\nPick a printer.");
  write("docs/b.md", "# Roadmap\nRemote printing is only a proposal.");
  const result = await catalog()[0]!.read({}, signal);
  assert.deepEqual(
    (result.rows as { heading: string }[]).map((r) => r.heading),
    ["Paper Kite", "Roadmap", "Usage", "Setup"],
  );
});

test("bounded scans ignore large files and stop on cancellation", async (t) => {
  const { write, catalog } = project(t);
  write("README.md", "Huge file.\n" + " ".repeat(128 * 1024));
  for (let i = 0; i < 45; i++)
    write("docs/item" + i + ".md", "# Topic\n" + "A line of content. ".repeat(100) + "\nAnother line.");
  const [tool] = catalog();
  await assert.rejects(async () => tool!.read({}, AbortSignal.abort()), { name: "AbortError" });
  const evidence = await tool!.read({}, signal);
  assert.ok(evidence.rows.length > 0 && evidence.rows.length <= 32);
  assert.doesNotMatch(JSON.stringify(evidence), /Huge file/);
  for (const row of evidence.rows as { id: string; excerpt: string }[]) {
    assert.ok(row.excerpt.length <= 320);
    const [expanded] = (await tool!.read({ id: row.id }, signal)).rows as { excerpt: string }[];
    assert.ok(expanded!.excerpt.length <= 1800);
  }
});
