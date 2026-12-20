import { test } from "node:test";
import assert from "./support/assert";
import { readAgentStream, type AgentToolCall } from "../src/agent-stream";
import { readToolChoices, selectedTools, updateToolChoices } from "../src/agent-tool-preferences";
import type { AgentGatewayCatalog } from "../shared/agent-lab";

const start = { type: "call", name: "describe", args: { id: "route:資料" }, id: "1" };
const finish = { type: "result", result: { data: "Declared only" }, id: "1" };
const end = { type: "answer", answer: "Done" };
const stream = (...events: unknown[]) => events.map(event => JSON.stringify(event)).join("\r\n");

test("the browser correlates interleaved, split UTF-8 tool events before the final answer", async () => {
  const events = stream(start, { ...start, id: "2" }, { ...finish, id: "2", replayed: true }, finish, end);
  const response = new Response(new ReadableStream({
    start(controller) {
      for (const byte of new TextEncoder().encode(events)) controller.enqueue(Uint8Array.of(byte));
      controller.close();
    },
  }));
  const snapshots: AgentToolCall[][] = [];
  assert.deepEqual(await readAgentStream(response, calls => snapshots.push(calls)), { answer: end.answer });
  assert.equal(snapshots.length, 4);
  assert.deepEqual(snapshots[0]![0], start);
  assert.equal(snapshots[2]![1]!.replayed, true);
  assert.equal(snapshots[2]![0]!.result, undefined);
  assert.deepEqual(snapshots[3]![0]!.result, finish.result);
  assert.equal(response.body?.locked, false);
});

test("browser rejects malformed, incomplete, duplicate and over-budget tool streams", async () => {
  for (const message of [
    "", "CANARY", stream(start), stream(start, end), stream(start, start, finish, end),
    stream(finish, end), stream(start, finish, finish, end), stream(end, end), stream({ type: "shell" }, end),
    stream({ ...end, answer: "a".repeat(12_001) }), " ".repeat(128_001),
    stream(...Array.from({ length: 9 }, (_, i) => [{ ...start, id: String(i) }, { ...finish, id: String(i) }]).flat(), end),
  ]) await assert.rejects(readAgentStream(new Response(message), () => {}), /incomplete or invalid/);
  const snapshots: AgentToolCall[][] = [];
  await assert.rejects(readAgentStream(new Response(stream(start, finish, { type: "error", error: "Fixture stopped." })),
    calls => snapshots.push(calls)), /Fixture stopped/);
  assert.deepEqual(snapshots.at(-1)?.[0]?.result, finish.result);
});

test("only routine toggles and layer-specific skill choices persist, scoped to their project", () => {
  const storage = new Map<string, string>();
  Object.defineProperty(globalThis, "localStorage", { configurable: true, value: {
    getItem: (key: string) => storage.get(key), setItem: (key: string, value: string) => storage.set(key, value),
  } });
  try {
    const group = { label: "Map", scope: "local" as const, defaultEnabled: true, tokens: 100, description: "Read" };
    const catalog: AgentGatewayCatalog = {
      projectKey: "one",
      groups: [{ ...group, id: "map" }, { ...group, id: "cloud", scope: "aws" }, { ...group, id: "source" },
        { ...group, id: "docs", scope: "aws" }, { ...group, id: "unknown" }],
      skills: [{ name: "help", description: "When needed", layer: "studio" },
        { name: "conventions", description: "When needed", layer: "project" }],
    };
    const scope = "dev", cloud = { profile: "fixture", account: "123456789012", region: "us-east-1", deployment: "demo", observedAt: "now" };
    let choices = readToolChoices("one");
    assert.deepEqual(selectedTools(catalog, choices, scope, cloud), { groups: ["map"], skills: ["help"] });
    choices = updateToolChoices(choices, scope, catalog.groups[0]!, false);
    choices = updateToolChoices(choices, scope, catalog.skills[1]!, true);
    for (const group of catalog.groups.slice(1, 4)) choices = updateToolChoices(choices, scope, group, true);
    assert.deepEqual(selectedTools(catalog, choices, scope, cloud), { groups: ["cloud", "source", "docs"], skills: ["help", "conventions"], cloud });
    assert.deepEqual(selectedTools(catalog, choices, scope).groups, ["source", "docs"]);
    assert.deepEqual(selectedTools(catalog, choices, "prod", cloud).groups, []);
    assert.deepEqual(selectedTools(catalog, readToolChoices("one"), scope, cloud), { groups: [], skills: ["help", "conventions"] });
    assert.deepEqual(selectedTools(catalog, readToolChoices("two"), scope, cloud), { groups: ["map"], skills: ["help"] });
    const key = [...storage.keys()][0]!;
    assert.deepEqual(JSON.parse(storage.get(key)!), { map: false, "skill:project:conventions": true });
    storage.set(key, '{"map":0,"source":true,"docs":true,"cloud":true,"skill:framework:conventions":true}');
    assert.deepEqual(selectedTools(catalog, readToolChoices("one"), scope, cloud), { groups: ["map"], skills: ["help"] });

    const application = { ...group, id: "application" }, documents = { ...group, id: "project-docs" };
    const local = { ...catalog, groups: [application, documents] };
    storage.set(key, '{"project-docs":true}');
    choices = readToolChoices("one");
    assert.deepEqual(selectedTools(local, choices, scope).groups, ["application"]);
    choices = updateToolChoices(choices, scope, documents, true);
    choices = updateToolChoices(choices, scope, application, false);
    assert.deepEqual(selectedTools(local, choices, scope).groups, ["project-docs"]);
    assert.deepEqual(selectedTools(local, choices, "other-selection").groups, []);
    assert.deepEqual(JSON.parse(storage.get(key)!), { application: false });
    assert.deepEqual(selectedTools(local, readToolChoices("one"), scope).groups, []);
  } finally { Reflect.deleteProperty(globalThis, "localStorage"); }
});
