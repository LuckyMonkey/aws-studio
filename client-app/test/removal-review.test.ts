import assert from "./support/assert";
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { BatchEditor } from "../server/edits/batch";
import { hashEditableFiles } from "../server/files";
import type { SnapshotBuilder } from "../server/snapshot";
import type { DraftEdit } from "../shared/api";

test("dependent resource removals can be reviewed but cannot write or export source", async (t) => {
  const root = mkdtempSync(path.join(tmpdir(), "studio-removal-review-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const file = path.join(root, "framework.config.ts");
  const original = "// source preserved during refused review\n";
  writeFileSync(file, original);
  const workflow = "workflow:example", task = "task:example", step = "lambda:step";
  const graph = {
    status: "ok",
    routes: [],
    targets: [workflow, task, step].map(ref => ({ ref, placement: { kind: "default" } })),
    networks: [{ id: "application" }],
    databaseNetworkId: "application",
    edges: [
      { id: "workflow-caller", from: "lambda:start-workflow", to: workflow, relation: "startsWorkflow" },
      { id: "task-caller", from: "lambda:run-task", to: task, relation: "runsTask" },
      { id: "task-step", from: workflow, to: task, relation: "step" },
      { id: "lambda-step", from: workflow, to: step, relation: "step" },
    ],
  };
  const revision = "fixture";
  const builder = { current: { snapshot: {
    revision, files: hashEditableFiles(root), models: { dev: graph, prod: graph }, source: { cdkLinks: { edges: [] } },
  } } } as unknown as SnapshotBuilder;
  const editor = new BatchEditor(root, builder, new Map());
  const cases: readonly [DraftEdit, readonly RegExp[]][] = [
    [{ kind: "removeWorkload", target: workflow }, [/lambda:start-workflow/]],
    [{ kind: "removeWorkload", target: task, deleteImplementation: true }, [/lambda:run-task/, /Update the workflow example/]],
    [{ kind: "removeWorkload", target: step }, [/Update the workflow example/]],
    [{ kind: "removeNetwork", network: "application" }, [/owns the application database/]],
  ];

  for (const [operation, blockers] of cases) {
    const plan = await editor.plan([operation], revision);
    assert.equal(plan.ok, false);
    assert.deepEqual(plan.changes, []);
    assert.equal(plan.removalIssues?.length, blockers.length);
    for (const blocker of blockers) assert.ok(plan.removalIssues?.some(issue => blocker.test(issue)));
    for (const verdict of Object.values(plan.preflight)) {
      assert.equal(verdict.ok, false);
      assert.deepEqual(verdict.diagnostics.map(diagnostic => diagnostic.message), plan.removalIssues);
    }
    await assert.rejects(editor.apply(plan.planId), /Fix the rejected settings/);
    assert.throws(() => editor.exportReviewedSource(plan.planId), /Fix rejected settings/);
  }

  assert.deepEqual(readdirSync(root), ["framework.config.ts"]);
  assert.equal(readFileSync(file, "utf8"), original);
});
