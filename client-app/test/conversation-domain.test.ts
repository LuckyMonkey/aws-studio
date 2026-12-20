import { randomUUID } from "node:crypto";
import { test } from "node:test";
import assert from "./support/assert";
import { capture, taskBoard } from "./conversation/fixture";
import { schema, snapshot as fixture } from "./browser/support/scenarios";
import { domainSummary, domainTools } from "../server/conversation/domain";
import { ConversationGateway, RESULT_LIMIT } from "../server/conversation/gateway";
import type { ToolSource } from "../server/conversation/tools";

const signal = new AbortController().signal;
const sourceWith = (changes: Partial<typeof schema>): ToolSource => ({
  snapshot: { ...fixture().snapshot, schema: { ...schema, ...changes } },
  mode: "prod",
});

test("Task Board exposes logical models and both directions of the focused relationship", async (t) => {
  const { snapshot, dispose } = await taskBoard();
  t.after(dispose);
  const source = { snapshot, mode: "dev" as const };
  const summary = domainSummary(source)!;
  assert.deepEqual(summary.models.slice().sort(), ["Project", "ProjectMember", "Task", "User"]);
  assert.equal(summary.models[0], "Project");
  assert.equal(summary.relationships.length, 2);
  assert.equal(summary.partial, true);
  const [tool] = domainTools(source);
  assert.equal(tool.name, "data_model");
  const task = await tool.read({ model: "Task" }, signal);
  assert.equal(task.provenance, "declared");
  const link = { from: "Task", to: "Project", cardinality: "N:1", optional: false };
  assert.deepEqual(task.rows, [{ model: "Task" }, link]);
  const project = await tool.read({ model: "Project" }, signal);
  assert.ok(project.rows.some((row) => JSON.stringify(row) === JSON.stringify(link)));
  assert.deepEqual((await tool.read({ model: "Unknown" }, signal)).rows, []);
});

test("missing, unsafe or ambiguous schema supplies no vocabulary", () => {
  const note = schema.tables[0];
  for (const tables of [
    [],
    [{ ...note, model: "Auth123456789012" }],
    [{ ...note, model: "AKIA1234567890ABCDEF" }],
    [note, { ...note, id: "other" }],
    [note, { ...note, model: "Other" }],
  ]) {
    const source = sourceWith({ tables });
    assert.equal(domainSummary(source), undefined);
    assert.deepEqual(domainTools(source), []);
  }
});

test("schema evidence excludes fields, policies, defaults, storage names, diagnostics and unresolved links", async () => {
  const canary = "UNSHARED_CANARY";
  const note = schema.tables[0];
  const source = sourceWith({
    problems: [canary],
    enums: [{ name: canary, values: [canary] }],
    tables: [
      {
        ...note,
        id: canary,
        table: canary,
        namespace: canary,
        rows: { exposed: true, sentence: canary },
        columns: [{ ...note.columns[0], name: canary, default: canary }],
      },
      { ...note, id: "shelf", model: "Shelf" },
      { ...note, id: "unsafe", model: "/tmp/" + canary },
    ],
    relations: ["shelf", "unsafe"].map((to) => ({
      id: canary,
      name: canary,
      from: canary,
      to,
      source: { ...note.source, file: canary },
      fields: [canary],
      references: [canary],
      cardinality: "1:1",
      nullable: true,
      onDelete: canary,
      onUpdate: canary,
    })),
  });
  const summary = domainSummary(source);
  const evidence = await domainTools(source)[0].read({}, signal);
  assert.doesNotMatch(JSON.stringify({ summary, evidence }), /UNSHARED_CANARY/);
  assert.deepEqual(summary, {
    models: ["Note", "Shelf"],
    relationships: ["Note 1:1 optional Shelf"],
    partial: true,
  });
  assert.deepEqual(evidence.rows, [
    { model: "Note" },
    { model: "Shelf" },
    { from: "Note", to: "Shelf", cardinality: "1:1", optional: true },
  ]);
  assert.ok(evidence.omitted?.length);
});

test("a large schema produces a small summary and independently pageable complete names", async () => {
  const tables = Array.from({ length: 500 }, (_, index) => ({
    ...schema.tables[0],
    id: String(index),
    model: ("Item" + index).padEnd(80, "_"),
  }));
  const source = sourceWith({ tables });
  const summary = domainSummary(source)!;
  assert.ok(JSON.stringify(summary).length < 400);
  assert.equal(summary.partial, true);
  assert.equal(summary.models[0], tables[0].model);
  const evidence = await domainTools(source)[0].read({}, signal);
  assert.equal(evidence.rows.length, tables.length);
  assert.deepEqual(evidence.rows.at(-1), { model: tables.at(-1)!.model });
  const gateway = new ConversationGateway({ snapshot: () => source.snapshot });
  const session = gateway.open(
    { requestId: randomUUID(), groups: ["application"], skills: [] },
    capture(source.snapshot, source.mode),
    {},
    signal,
  );
  const first = (await session.call("data_model", {})) as { cursor: string; data: unknown[] };
  assert.ok(first.cursor && first.data.length);
  assert.ok(JSON.stringify(first).length <= RESULT_LIMIT);
  const next = (await session.call("data_model", { cursor: first.cursor })) as { data: unknown[] };
  assert.ok(JSON.stringify(next).length <= RESULT_LIMIT);
  assert.deepEqual(next.data[0], { model: tables[first.data.length].model });
});
