import { randomUUID } from "node:crypto";
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import assert from "./support/assert";
import { AgentLabService, conversationPrompt } from "../server/agent-lab";
import { asksAboutApplication, projectBrief } from "../server/conversation/application";
import { ConversationGateway, RESULT_LIMIT } from "../server/conversation/gateway";
import type { AgentStreamEvent } from "../shared/agent-lab";
import type { Snapshot } from "../shared/model";
import { snapshot as synthetic } from "./browser/support/scenarios";
import { capture, taskBoard } from "./conversation/fixture";

const signal = new AbortController().signal;
const messages = (content: string) => [{ role: "user" as const, content }];

test("whole-project questions handle names, spacing and scope without hijacking technical or selected questions", () => {
  for (const question of [
    "Tell me about Task Board.",
    "What's TaskBoard?",
    "Explain task-board!",
    "what does this app do?",
    "Who is it for?",
    "Can you give me a product overview?",
    "What can users do here?",
    "Describe my project in plain English.",
  ])
    assert.ok(asksAboutApplication(question, "task-board"), question);
  assert.ok(asksAboutApplication("Tell me about Café 東京", "Café-東京"));
  assert.ok(asksAboutApplication("What is this application?", undefined, true));
  for (const question of [
    "Describe the session handler",
    "What does the selected worker do?",
    "Tell me about Task Board costs.",
    "What is the project revision?",
    "How many tasks are there?",
    "Explain why this failed.",
    "Is the app deployed?",
  ])
    assert.equal(asksAboutApplication(question, "task-board"), false, question);
  for (const question of ["What is this?", "Explain it", "Overview", "Who is it for?"])
    assert.equal(asksAboutApplication(question, "task-board", true), false, question);
});

test("Task Board separates client selections, generated API, user vocabulary and optional project guidance", async (t) => {
  const { snapshot, dispose } = await taskBoard();
  t.after(dispose);
  const gateway = new ConversationGateway({ snapshot: () => snapshot });
  const catalog = gateway.catalog("dev");
  const context = capture(snapshot);
  assert.equal(catalog.groups.find((g) => g.id === "application")?.defaultEnabled, true);
  assert.equal(catalog.groups.find((g) => g.id === "project-docs")?.defaultEnabled, false);
  const open = (groups: string[]) =>
    gateway.open({ groups, skills: ["explain-the-project"], requestId: randomUUID() }, context, {}, signal);
  const session = open(catalog.groups.filter((g) => g.defaultEnabled).map((g) => g.id));
  const question = messages("Tell me about Task Board.");
  const prompt = conversationPrompt(question, context, session);
  assert.match(prompt, /Before answering, call project_brief with/);
  assert.match(prompt, /Skip implementation lists/);
  assert.doesNotMatch(
    prompt,
    /lambda:sign-in|project_docs|updateTask|olderErrorsUnread|workloadsOmitted|observations/,
  );
  assert.ok(prompt.length < 3500);
  const briefing = await session.call("project_brief", {});
  assert.ok(JSON.stringify(briefing).length <= RESULT_LIMIT);
  const { data } = briefing as { data: any[] };
  assert.ok(data[0].dataModel.models.includes("Task"));
  assert.ok(data[0].dataModel.relationships.includes("Task N:1 Project"));
  assert.ok(data[0].savedGraphQL.selectedInClient.mutation.includes("createProject"));
  assert.ok(data[0].savedGraphQL.schemaOnly.mutation.includes("updateTask"));
  assert.ok(!data.some((row) => row.id === "lambda:sign-in"));
  assert.match(JSON.stringify(await session.call("project_brief", { query: "sign in" })), /lambda:sign-in/);
  assert.match(JSON.stringify(await session.call("project_docs", {})), /unavailable/);
  assert.match(JSON.stringify(await session.call("project_brief", { query: "update task" })), /updateTask/);
  const docs = open(["application", "project-docs"]);
  assert.match(conversationPrompt(question, context, docs), /call project_brief and project_docs with/);
  assert.match(JSON.stringify(await docs.call("project_docs", {})), /active project role/);
  const guide = await docs.call("load_skill", { name: "explain-the-project" });
  assert.match(JSON.stringify(guide), /invented persona/);
  const scoped = conversationPrompt(messages("What is the workload ID for sign-in?"), context, docs);
  assert.doesNotMatch(scoped, /Before answering, call/);
  assert.match(scoped, /lambda:sign-in/);
  assert.doesNotMatch(conversationPrompt(question, context, open(["map"])), /Before answering, call/);
});

test("a worker without a README or API can be understood from its trigger, description and declared handoff", async () => {
  const base = synthetic().snapshot;
  const model = base.models.dev;
  const canary = "PRIVATE_CANARY";
  const worker = {
    ...model.targets[0],
    role: "event" as const,
    id: "sort-parcels",
    ref: "lambda:sort-parcels",
    environment: [{ name: "HIDDEN", value: { kind: "literal" as const, value: canary } }],
    implementation: { ready: false, problems: [canary] },
    lanes: { ...model.targets[0].lanes, local: true, cloud: false },
  };
  const next = { ...model.targets[1], ref: "workflow:dispatch", id: "dispatch", role: "workflow" as const };
  const snapshot: Snapshot = {
    ...base,
    application: { name: "parcels" },
    projectSummary: undefined,
    schema: { ...base.schema!, tables: [], relations: [] },
    descriptions: {
      values: { [worker.ref]: "Routes parcels to the next available depot. password=" + canary },
    },
    models: {
      ...base.models,
      dev: {
        ...model,
        targets: [worker, next],
        routes: [],
        triggers: [
          {
            event: worker.id,
            id: "created",
            key: "key",
            resource: "resource:incoming",
            accepts: "file",
            adapter: "objectCreated",
            options: { unshared: canary },
          },
        ],
        edges: [
          {
            id: "edge",
            from: worker.ref,
            to: next.ref,
            relation: "startsWorkflow",
            provenance: "declared",
            label: canary,
          },
          {
            id: "other",
            from: worker.ref,
            to: canary,
            relation: "secret",
            provenance: "declared",
            label: canary,
          },
        ],
      },
    },
  };
  const result = JSON.stringify(await projectBrief({ snapshot, mode: "dev" }).read({}, signal));
  for (const expected of [
    "depot",
    "objectCreated",
    "startsWorkflow",
    "workflow:dispatch",
    "incomplete",
    "local only",
  ])
    assert.ok(result.includes(expected), expected);
  assert.doesNotMatch(result, /PRIVATE_CANARY|savedGraphQL|dataModel|resource:incoming|HIDDEN/);
});

test("a distinct documented route survives dozens of generic handlers, aliases and an example", async () => {
  const base = synthetic().snapshot,
    model = base.models.dev;
  const target = { ...model.targets[0], id: "reserve", ref: "lambda:reserve" };
  const route = {
    ...model.routes[0],
    id: "route:http:/reserve",
    kind: "http" as const,
    path: "/reserve",
    target: target.ref,
    origin: "http",
    auth: true,
  };
  const noise = Array.from({ length: 65 }, (_, i) => ({
    ...target,
    id: "sign-in-" + i,
    ref: "lambda:sign-in-" + i,
  }));
  const sample = { ...target, id: "book-demo", ref: "lambda:book-demo" };
  const snapshot = {
    ...base,
    application: { name: "lending" },
    displayNames: { values: { [target.ref]: "Reserve a book" } },
    descriptions: {
      values: {
        [route.id]: "Readers reserve available copies for pickup.",
        [sample.ref]: "Example using a public catalog.",
        ...Object.fromEntries(noise.map((t) => [t.ref, "Opens a session."])),
      },
    },
    models: {
      ...base.models,
      dev: { ...model, targets: [...noise, sample, target], routes: [route], edges: [] },
    },
  };
  const result = await projectBrief({ snapshot, mode: "dev" }).read({}, signal);
  assert.match(JSON.stringify(result.rows[1]), /Readers reserve/);
  assert.match(JSON.stringify(result.rows[1]), /Reserve a book/);
  assert.doesNotMatch(JSON.stringify(result), /book-demo|sign-in-1/);
});

test("both adapters see the same plan. File and schema evidence cross only on enabled calls, then replay without disk reads", async (t) => {
  const root = mkdtempSync(path.join(realpathSync(tmpdir()), "studio-brief-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const file = path.join(root, "README.md");
  const base = synthetic().snapshot;
  const snapshot = { ...base, repositoryRoot: root, application: { name: "field-notes" } };
  const context = JSON.stringify(capture(snapshot));
  const responses: string[] = [];
  const events: AgentStreamEvent[] = [];
  let ownerReads = 0;
  const service = new AgentLabService({
    owner: {
      snapshot() {
        ownerReads++;
        return snapshot;
      },
    },
    runProvider: async ({ gateway, prompt }) => {
      assert.match(prompt, /Before answering, call project_brief and project_docs/);
      assert.doesNotMatch(prompt, /TRAIL_MARKER|CHANGED_MARKER|"models":/);
      const evidence = await Promise.all(
        ["project_brief", "project_docs"].map((name) => gateway.call(name, {})),
      );
      responses.push(JSON.stringify({ prompt, evidence }));
      assert.match(JSON.stringify(evidence), /TRAIL_MARKER/);
      assert.doesNotMatch(JSON.stringify(evidence), /CHANGED_MARKER/);
      return { answer: "Complete." };
    },
  });
  t.after(() => service.dispose());
  for (const provider of ["claude", "codex"]) {
    writeFileSync(file, "# Overview\nTRAIL_MARKER\n");
    const tools = { requestId: randomUUID(), groups: ["application", "project-docs"], skills: [] };
    const input = { provider, tools, context, messages: messages("Tell me about Field Notes.") };
    await service.chat(input, undefined, (e) => events.push(e));
    writeFileSync(file, "# Overview\nCHANGED_MARKER\n");
    const before = ownerReads;
    await service.chat({ ...input, tools: { ...tools, replay: true } }, undefined, (e) => events.push(e));
    assert.equal(ownerReads, before);
    assert.ok(
      events
        .slice(-4)
        .filter((e) => e.type === "result")
        .every((e) => e.replayed),
    );
  }
  assert.equal(events.length, 16);
  assert.equal(new Set(responses).size, 1);
});
