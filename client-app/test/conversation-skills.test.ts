import { randomUUID } from "node:crypto";
import { linkSync, mkdirSync, symlinkSync, writeFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import assert from "./support/assert";
import { capture, taskBoard } from "./conversation/fixture";
import { ConversationGateway } from "../server/conversation/gateway";
import { readProjectSummary } from "../server/project-summary";

test("Project skill discovery rejects escaping paths, executable metadata, name collisions and malformed documents", async (t) => {
  const { snapshot, dispose } = await taskBoard();
  t.after(dispose);
  const base = path.join(snapshot.repositoryRoot, "framework-config/studio/skills");
  function add(name: string, markdown: string) {
    const dir = path.join(base, name);
    mkdirSync(dir, { recursive: true });
    writeFileSync(path.join(dir, "SKILL.md"), markdown);
    return dir;
  }
  const doc = (name: string, extra = "") => `---
name: ${name}
description: Explain board conventions.
${extra}---
Read board access first. password=PRIVATE_CANARY /Users/PRIVATE_CANARY 123456789012`;
  add("board-guide", doc("board-guide"));
  add("wrong", doc("guide"));
  add("review-access", doc("review-access"));
  add("agentcore", doc("agentcore"));
  add("allows", doc("allows", "allowed-tools: shell\n"));
  add("empty", "---\nname: empty\ndescription: Empty.\n---\n");
  add("bad--name", doc("bad--name"));
  add("too-big", doc("too-big") + "x".repeat(9000));
  add("aliases", doc("aliases", "metadata: {a: &a hello, b: *a}\n"));
  add("bad-yaml", doc("bad-yaml", "description: duplicate\n"));
  const outside = path.join(snapshot.repositoryRoot, "outside");
  mkdirSync(outside);
  writeFileSync(path.join(outside, "SKILL.md"), doc("escape"));
  symlinkSync(outside, path.join(base, "escape"), process.platform === "win32" ? "junction" : "dir");
  mkdirSync(path.join(base, "linked"));
  writeFileSync(path.join(outside, "linked"), doc("linked"));
  linkSync(path.join(outside, "linked"), path.join(base, "linked", "SKILL.md"));
  linkSync(path.join(outside, "linked"), path.join(outside, "README.md"));
  assert.equal(readProjectSummary(outside), undefined);
  const gateway = new ConversationGateway({ snapshot: () => snapshot });
  const project = gateway.catalog("dev").skills.filter((s) => s.layer === "project");
  assert.deepEqual(
    project.map((s) => s.name),
    ["board-guide"],
  );
  assert.equal(project[0]?.defaultEnabled, false);
  assert.doesNotMatch(JSON.stringify(project), /PRIVATE_CANARY/);
  const context = capture(snapshot);
  const selection = { groups: [], skills: ["board-guide"], requestId: randomUUID() };
  const session = gateway.open(selection, context, {}, new AbortController().signal);
  add("board-guide", doc("board-guide") + " UPDATED");
  const result = JSON.stringify(await session.call("load_skill", { name: "board-guide" }));
  assert.match(result, /Read board access/);
  assert.doesNotMatch(result, /UPDATED|PRIVATE_CANARY|123456789012/);
  assert.throws(
    () =>
      gateway.open(
        { ...selection, requestId: randomUUID(), skills: ["escape"] },
        context,
        {},
        new AbortController().signal,
      ),
    /unavailable/,
  );
  const fresh = gateway.open(
    { ...selection, requestId: randomUUID() },
    context,
    {},
    new AbortController().signal,
  );
  assert.match(JSON.stringify(await fresh.call("load_skill", { name: "board-guide" })), /UPDATED/);
});
