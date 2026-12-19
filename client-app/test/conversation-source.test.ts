import { randomUUID } from "node:crypto";
import { appendFileSync, linkSync, readFileSync, unlinkSync, writeFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import assert from "./support/assert";
import { capture, taskBoard } from "./conversation/fixture";
import { ConversationGateway } from "../server/conversation/gateway";
import { descriptor, validArgs } from "../server/conversation/tools";
import { sourceTools } from "../server/conversation/source";
import { sha256 } from "../server/files";
import type { Snapshot } from "../shared/model";

const id = "lambda:demo-board";
const tools = (snapshot: Snapshot) => sourceTools({ mode: "dev", snapshot });

test("Task Board declaration excerpts use only accepted current workload IDs, hashes and spans", async (t) => {
  const { snapshot, dispose } = await taskBoard();
  t.after(dispose);
  const [tool] = tools(snapshot);
  const signal = new AbortController().signal;
  const gateway = new ConversationGateway({ snapshot: () => snapshot });
  const context = capture(snapshot);
  const choice = { requestId: randomUUID(), groups: ["source"], skills: [] };
  assert.equal(gateway.catalog("dev").groups.find((group) => group.id === "source")?.defaultEnabled, false);
  for (const status of [{ stale: true }, { evaluating: true }])
    assert.throws(
      () => gateway.open(choice, { ...context, source: { ...context.source, ...status } }, {}, signal),
      /fresh model/,
    );
  const disabled = gateway.open({ ...choice, groups: [], requestId: randomUUID() }, context, {}, signal);
  assert.match(JSON.stringify(await disabled.call("source", { id })), /unavailable/);
  const enabled = gateway.open(choice, context, {}, signal);
  assert.deepEqual(
    enabled.tools.map((tool) => tool.name),
    ["source"],
  );
  const entry = snapshot.source.entities[id]!;
  const { file, line } = entry.value;
  const absolute = path.join(snapshot.repositoryRoot, file);
  const original = readFileSync(absolute, "utf8");
  assert.equal(tool.name, "source");
  assert.ok(!validArgs(descriptor(tool), { id, path: file }));
  assert.ok(!validArgs(descriptor(tool), { id, range: "1-100" }));
  for (const invalid of ["../framework.config.ts", file, "resource:cognito", "route:http:/demo/board"])
    assert.deepEqual((await tool.read({ id: invalid }, signal)).rows, []);
  const result = await tool.read({ id }, signal);
  assert.deepEqual(result.rows[0], { line: line + 1, excerpt: 'directory: "…"' });
  assert.match(JSON.stringify(result.rows), /methods: \[…\]/);
  assert.match(JSON.stringify(result.rows), /vpc: <reference>/);
  assert.doesNotMatch(JSON.stringify(result), /compute|applicationVpc|512|GET|tags|environment|demo/);
  const recorded = await enabled.call("source", { id });
  assert.deepEqual((recorded as { data: unknown[] }).data, result.rows);
  appendFileSync(absolute, "// changed after capture");
  assert.deepEqual((await tool.read({ id }, signal)).rows, []);
  const replay = gateway.open({ ...choice, replay: true }, context, {}, signal);
  assert.deepEqual(await replay.call("source", { id }), recorded);
  writeFileSync(absolute, original);
  linkSync(absolute, absolute + ".linked");
  assert.deepEqual((await tool.read({ id }, signal)).rows, []);
  unlinkSync(absolute + ".linked");

  const isolated = { ...snapshot, source: { ...snapshot.source, entities: { [id]: entry } } };
  assert.deepEqual(tools({ ...isolated, files: {} }), []);
  const models = snapshot.models;
  assert.deepEqual(tools({ ...isolated, models: { ...models, dev: { ...models.dev, stale: true } } }), []);
  for (const file of [
    "cdk-app/framework-inputs.ts",
    "framework-config/../outside.ts",
    "framework-config/.env.ts",
    "framework-config/inputs/private.ts",
    "framework-config/studio/test.ts",
    "framework-config/templates/code.ts",
    "framework-config/.cache/generated.ts",
    "framework-config/package-lock.ts",
    "framework-config/cdk.out/app.ts",
  ]) {
    const entity = { ...entry, value: { ...entry.value, file } };
    assert.deepEqual(
      tools({
        ...snapshot,
        files: { [file]: sha256(original) },
        source: { ...snapshot.source, entities: { [id]: entity } },
      }),
      [],
    );
  }

  // Simulate an indexed declaration containing sensitive adjacent and nested text.
  const prefix = "const CANARY = { tools: ['CANARY'] }, target = ";
  const declaration = `{
    ...CANARY,
    auth: /*CANARY*/ process.env.CANARY ? true : false,
    methods: ["CANARY"], // CANARY
    runtime: \`CANARY\${CANARY}\`,
    memorySize: 938749,
    directory: CANARY("CANARY"),
    cloud: { CANARY: /CANARY/ },
    environment: { CANARY: "CANARY" },
    secrets: { CANARY },
    [CANARY]: "CANARY",
    "database": true,
  }`;
  const read = (declaration: string) => {
    const text = prefix + declaration + ", sibling = { tools: [] };";
    writeFileSync(absolute, text);
    const value = { ...entry.value, start: prefix.length, end: prefix.length + declaration.length };
    const indexed = {
      ...snapshot,
      files: { [file]: sha256(text) },
      source: { ...snapshot.source, entities: { [id]: { ...entry, value } } },
    };
    return tools(indexed)[0]!.read({ id }, signal);
  };
  const excerpt = await read(declaration);
  assert.deepEqual(excerpt.rows, [
    { line: 2, excerpt: "...…" },
    { line: 3, excerpt: "auth: … ? … : …" },
    { line: 4, excerpt: "methods: […]" },
    { line: 5, excerpt: "runtime: …" },
    { line: 6, excerpt: "memorySize: <number>" },
    { line: 7, excerpt: "directory: …(…)" },
    { line: 8, excerpt: "cloud: { … }" },
  ]);
  assert.doesNotMatch(JSON.stringify(excerpt), /CANARY|938749|process|environment|secrets|tools|database/);
  const many = await read("{" + "...CANARY,".repeat(40) + "}");
  assert.equal(many.rows.length, 32);
  assert.match(JSON.stringify(many.omitted), /first 32/);
  assert.deepEqual((await read("CANARY({ auth: true })")).rows, []);
  assert.deepEqual((await read("{auth: true," + " ".repeat(512 * 1024) + "}")).rows, []);
});
