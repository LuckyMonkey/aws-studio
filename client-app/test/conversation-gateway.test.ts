import path from "node:path";
import { renameSync } from "node:fs";
import { test } from "node:test";
import assert from "./support/assert";
import { randomUUID } from "node:crypto";
import { taskBoard, capture } from "./conversation/fixture";
import { questions, score } from "./conversation/questions";
import { conversationPrompt as packed } from "./conversation/packed";
import { AgentLabService, conversationPrompt } from "../server/agent-lab";
import { ConversationGateway, RESULT_LIMIT } from "../server/conversation/gateway";
import { safeText } from "../server/conversation/tools";
import type { AgentStreamEvent } from "../shared/agent-lab";

test("Task Board inventory, bounded evidence and replay", async (t) => {
  const { snapshot, dispose } = await taskBoard();
  t.after(dispose);
  const context = capture(snapshot);
  let current: typeof snapshot | undefined = snapshot;
  const owner = { snapshot: () => current };
  const gateway = new ConversationGateway(owner);
  const catalog = gateway.catalog("dev");
  assert.equal(catalog.groups.find((g) => g.id === "docs")?.defaultEnabled, false);
  const docs = gateway.open(
    { groups: ["docs"], skills: [], requestId: randomUUID() },
    context,
    {},
    new AbortController().signal,
  );
  assert.deepEqual(
    docs.tools.map((tool) => tool.name),
    ["aws_docs"],
  );
  assert.match(
    JSON.stringify(await docs.call("aws_docs", { service: "Lambda", topic: "private arbitrary query" })),
    /unavailable/,
  );
  assert.deepEqual(
    catalog.skills.filter((s) => s.layer === "studio").map((s) => s.name),
    ["debug-a-request", "explain-the-project", "local-runtime", "review-access", "studio-navigation"],
  );
  assert.ok(!gateway.catalog("prod").skills.some((s) => s.name === "debug-a-request"));
  const selection = { requestId: randomUUID(), groups: ["map"], skills: ["debug-a-request"] };
  const signal = new AbortController().signal;
  const events: AgentStreamEvent[] = [];
  const messages = [{ role: "user" as const, content: questions[0]!.question }];
  const session = gateway.open(selection, context, messages, signal, (e) => events.push(e));
  assert.deepEqual(session.tools.map((t) => t.name).sort(), [
    "connections",
    "describe",
    "issues",
    "load_skill",
    "overview",
    "search",
  ]);
  const read = async (name: string, args: unknown = {}) => {
    const result = (await session.call(name, args)) as any;
    assert.ok(JSON.stringify(result).length <= RESULT_LIMIT);
    assert.equal(result.provenance, "declared");
    return result;
  };
  const overview = await read("overview");
  assert.deepEqual(overview.data[0].counts.workloads, 31);
  assert.equal(overview.data[0].counts.routes, 19);
  assert.equal(overview.data[0].counts.resources, 125);
  assert.equal((await read("describe", { ids: ["lambda:sign-in"] })).data[0].compute.memoryMiB, 128);
  assert.ok(
    (await read("connections", { id: "lambda:sign-in", direction: "outgoing" })).data.some(
      (r: any) => r.to === "resource:cognito.trustedOriginsCsv",
    ),
  );
  const page = await read("search", { query: "resource" });
  assert.ok(page.truncated && page.cursor);
  const next = await read("search", { cursor: page.cursor, query: "resource" });
  assert.notEqual(next.data[0].id, page.data[0].id);
  assert.ok((await read("search", { cursor: page.cursor, query: "changed" })).error);
  assert.match((await read("load_skill", { name: "debug-a-request" })).data[0].body, /olderErrorsUnread/);
  assert.ok((await read("load_skill", { name: "studio-navigation" })).error);
  await assert.rejects(session.call("overview", {}), /limit/);
  assert.equal(events.length, 16);
  assert.equal(questions.length, 30);
  const prompt = conversationPrompt(messages, context, session);
  assert.ok(prompt.length < 3500);
  assert.ok(prompt.length < packed(messages, context).length / 2);
  assert.ok(!prompt.includes("Signs users in with Cognito"));
  assert.deepEqual(score(1, "128 MiB", ""), { correct: true, grounded: false });
  const concurrent = gateway.open({ ...selection, requestId: randomUUID() }, context, messages, signal);
  const pair = await Promise.all([
    concurrent.call("search", { query: "resource" }),
    concurrent.call("search", { query: "resource" }),
  ]);
  assert.deepEqual(pair[0], pair[1]);
  current = undefined;
  const retry = gateway.open({ ...selection, replay: true }, context, messages, signal, (e) =>
    events.push(e),
  );
  assert.deepEqual(await retry.call("overview", {}), overview);
  assert.match(JSON.stringify(events.at(-1)), /"replayed":true/);
  assert.match(JSON.stringify(await retry.call("issues", {})), /No recorded result/);
  assert.throws(() => gateway.open({ ...selection, replay: true }, context, [], signal), /unavailable/);
  gateway.clear();
  assert.throws(() => gateway.open({ ...selection, replay: true }, context, messages, signal), /unavailable/);
});

test("Privacy canaries, capability filtering and both service paths", async (t) => {
  const { snapshot, dispose } = await taskBoard();
  t.after(dispose);
  const model = snapshot.models.dev;
  const id = model.targets[0]!.ref;
  const poison = "PRIVATE_CANARY";
  const data = {
    ...snapshot,
    descriptions: { values: { [id]: "password=" + poison + " /Users/" + poison + " 123456789012" } },
    models: {
      ...snapshot.models,
      dev: {
        ...model,
        edges: [],
        routes: [],
        networks: [],
        gateways: [],
        targets: [
          {
            ...model.targets[0]!,
            environment: [{ name: "SAFE", value: { kind: "literal" as const, value: poison } }],
          },
        ],
        resources: model.resources.map((r) => ({ ...r, default: poison, authoredValue: poison })),
        diagnostics: [{ severity: "error" as const, stage: "load" as const, message: poison }],
      },
    },
  };
  const context = capture(data);
  const selection = { requestId: randomUUID(), groups: ["map"], skills: [] };
  const events: AgentStreamEvent[] = [];
  const service = new AgentLabService({
    owner: { snapshot: () => data },
    runProvider: async ({ gateway, prompt }) => {
      assert.doesNotMatch(prompt, /PRIVATE_CANARY|123456789012/);
      assert.ok(
        !gateway.tools.some((t) => ["connections", "load_skill", "routes", "network"].includes(t.name)),
      );
      await gateway.call("describe", { ids: [id, model.resources[0]!.id] });
      await gateway.call("issues", {});
      await gateway.call("search", { query: "password=" + poison });
      await gateway.call("describe", { ids: [id], path: poison });
      return { answer: "Done" };
    },
  });
  t.after(() => service.dispose());
  for (const provider of ["claude", "codex"]) {
    const payload = {
      provider,
      tools: { ...selection, requestId: randomUUID() },
      context: JSON.stringify(context),
      messages: [{ role: "user", content: "Describe this." }],
    };
    assert.equal((await service.chat(payload, undefined, (e) => events.push(e))).answer, "Done");
    await assert.rejects(service.chat({ ...payload, context: undefined }), /Include Studio context/);
    await assert.rejects(
      service.chat({ ...payload, tools: { ...selection, groups: ["shell"] } }),
      /unavailable/,
    );
    await assert.rejects(
      service.chat({
        ...payload,
        context: JSON.stringify({ ...context, source: { ...context.source, revision: "stale" } }),
        tools: selection,
      }),
      /Source changed/,
    );
  }
  assert.equal(events.length, 16);
  assert.doesNotMatch(JSON.stringify(events), /PRIVATE_CANARY|123456789012/);
  assert.equal(safeText("https://docs.aws.amazon.com/"), "https://docs.aws.amazon.com/");
  assert.doesNotMatch(safeText("C:\\private\\PRIVATE_CANARY"), /CANARY/);
});

test("Security uses declaration metadata only and follows the selected mode", async (t) => {
  const { snapshot, dispose } = await taskBoard();
  t.after(dispose);
  const gateway = new ConversationGateway({ snapshot: () => snapshot });
  const session = gateway.open(
    { requestId: randomUUID(), groups: ["security"], skills: [] },
    capture(snapshot),
    {},
    new AbortController().signal,
  );
  assert.deepEqual(
    session.tools.map((t) => t.name),
    ["access", "routes", "inputs", "network"],
  );
  const routes = (await session.call("routes", {})) as any;
  const signIn = routes.data.find((r: any) => r.path === "/sign-in");
  assert.equal(signIn.auth, false);
  assert.equal(signIn.target, "lambda:sign-in");
  assert.equal(routes.data.find((r: any) => r.path === "/graphql").auth, true);
  const grant = (await session.call("access", { id: "lambda:graphql-api" })) as any;
  assert.ok(grant.data.length > 1);
  const network = (await session.call("network", { id: "application" })) as any;
  assert.ok(network.data[0].subnets.length);
  const inputs = (await session.call("inputs", {})) as any;
  assert.ok(inputs.data.length);
  assert.doesNotMatch(
    JSON.stringify(inputs),
    /"(?:value|authoredValue|default|choices|expression|reasons|literal)":/,
  );
  assert.match(JSON.stringify(await session.call("inputs", { path: ".env" })), /unavailable/);
  const empty = {
    ...snapshot,
    models: {
      ...snapshot.models,
      prod: { ...snapshot.models.prod, targets: [], routes: [], resources: [], edges: [], networks: [] },
    },
  };
  assert.ok(
    !new ConversationGateway({ snapshot: () => empty })
      .catalog("prod")
      .groups.some((g) => g.id === "security"),
  );
});

test("Excluding context still uses the private provider transport with no tools", async (t) => {
  const service = new AgentLabService({
    owner: {
      snapshot: () => {
        throw new Error("Unexpected read");
      },
    },
    runProvider: async ({ gateway, prompt }) => {
      assert.deepEqual(gateway.tools, []);
      assert.match(prompt, /not-included/);
      return { answer: "OK" };
    },
  });
  t.after(() => service.dispose());
  assert.equal(
    (await service.chat({ provider: "codex", messages: [{ role: "user", content: "Hello" }] })).answer,
    "OK",
  );
});

test("Only the opened release supplies framework guides, gated by model features", async (t) => {
  const { snapshot, dispose } = await taskBoard();
  t.after(dispose);
  const gateway = new ConversationGateway({ snapshot: () => snapshot });
  const catalog = gateway.catalog("dev");
  const names = catalog.skills.filter((s) => s.layer === "framework").map((s) => s.name);
  for (const expected of [
    "declarations",
    "auth-flows",
    "database-changes",
    "agentcore",
    "workflows-and-events",
    "dev-deployment",
    "typed-contracts",
    "network-and-egress",
  ])
    assert.ok(names.includes(expected), expected);
  assert.ok(!names.includes("prod-deployment"));
  assert.ok(gateway.catalog("prod").skills.some((s) => s.name === "prod-deployment"));
  const session = gateway.open(
    { skills: names, groups: [], requestId: randomUUID() },
    capture(snapshot),
    {},
    new AbortController().signal,
  );
  const guide = await session.call("load_skill", { name: "declarations" });
  assert.match(JSON.stringify(guide), /FRAMEWORK.md/);
  const bare = {
    ...snapshot,
    models: {
      ...snapshot.models,
      dev: {
        ...snapshot.models.dev,
        managedDatabase: undefined,
        targets: [],
        routes: [],
        gateways: [],
        networks: [],
      },
    },
  };
  const filtered = new ConversationGateway({ snapshot: () => bare }).catalog("dev");
  for (const feature of ["database-changes", "agentcore", "network-and-egress", "typed-contracts"])
    assert.ok(!filtered.skills.some((s) => s.name === feature));
  const directory = path.join(snapshot.repositoryRoot, "node_modules/aws-studio/docs/skills");
  renameSync(directory, directory + ".unavailable");
  const without = gateway.catalog("dev").skills;
  assert.ok(without.every((s) => s.layer === "studio"));
  assert.ok(without.some((s) => s.name === "studio-navigation"));
});

test("Conversation redacts recognizable credentials and private paths in answers and subsequent turns", async (t) => {
  const privateText = "Bearer PRIVATE_CANARY at /Users/PRIVATE_CANARY/file for 123456789012";
  const service = new AgentLabService({
    owner: { snapshot: () => undefined },
    runProvider: async ({ prompt }) => {
      assert.doesNotMatch(prompt, /PRIVATE_CANARY|123456789012/);
      assert.match(prompt, /Which route/);
      return { answer: "Use routes. " + privateText };
    },
  });
  t.after(() => service.dispose());
  const { answer } = await service.chat({
    provider: "codex",
    messages: [
      { role: "user", content: "Which route? " + privateText },
      { role: "assistant", content: privateText },
      { role: "user", content: "Continue." },
    ],
  });
  assert.match(answer, /^Use routes/);
  assert.doesNotMatch(answer, /PRIVATE_CANARY|123456789012/);
});
