import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { test } from "node:test";
import { testProjectRoot } from "../../scripts/test-project";
import assert from "./support/assert";
import { taskBoard, capture } from "./conversation/fixture";
import { cloudTools, isCloudBinding, type CloudOwner } from "../server/conversation/aws-cloud";
import { ConversationGateway } from "../server/conversation/gateway";
import { AwsObserver } from "../server/deploy/observe";
import { Tools } from "../server/deploy/process";
import { CLOUD_OBSERVATION_TTL } from "../shared/agent-cloud";
import type { StatusView } from "../shared/deploy";

const binding = {
  profile: "fixture-only",
  deployment: "board-prod",
  account: "123456789012",
  region: "us-west-2",
  observedAt: "2026-12-16T00:00:00.000Z",
};
const { profile, deployment, region, account, observedAt } = binding;
const actor = `arn:aws:sts::${account}:assumed-role/Fixture/session`;
const stack = "BoardProdCompute";
const stackId = `arn:aws:cloudformation:${region}:${account}:stack/${stack}/1234-5678`;
const appId = "01234567-abcd-abcd-abcd-123456789012";
const target = {
  name: deployment,
  mode: "prod",
  stage: "prod",
  appId,
  account,
  region,
  origin: "declared",
} as const;
const tagged = {
  name: stack,
  status: "CREATE_COMPLETE",
  health: "complete",
  evidence: "tags",
  identity: { deployment, mode: "prod" },
} as const;
const cached: StatusView = {
  context: { profile, account, region, arn: actor },
  deployment,
  observedAt,
  detail: {
    ...target,
    contracts: [2],
    stacks: [tagged],
    state: { kind: "ready", stacks: [tagged] },
    events: [],
    changeSets: [],
  },
  deployments: [],
  targets: [],
  unreadable: [],
  unrecognized: [],
  records: {},
};
const live = () => ({
  actor,
  stack: {
    StackName: stack,
    StackId: stackId,
    StackStatus: "UPDATE_COMPLETE",
    Tags: Object.entries({
      "framework:owner": "matts-aws-framework",
      "framework:mode": "prod",
      "framework:deployment": deployment,
      "framework:app-id": appId,
      "framework:stage": "prod",
      "user:private": "PRIVATE_CANARY",
    }).map(([Key, Value]) => ({ Key, Value })),
    Outputs: [{ OutputValue: "PRIVATE_CANARY" }],
  },
  resources: [
    {
      logicalId: "BoardHandler",
      type: "AWS::Lambda::Function",
      physical: "BoardProd-Function-PRIVATE_CANARY",
    },
    { logicalId: "BoardLogs", type: "AWS::Logs::LogGroup", physical: "/aws/lambda/PRIVATE_CANARY" },
    { logicalId: "Injected", type: "AWS::Logs::LogGroup", physical: '"); evil()' },
    { logicalId: "Unrelated", type: "AWS::S3::Bucket", physical: "bucket" },
  ],
  events: [
    { logicalId: "BoardHandler", time: observedAt, status: "UPDATE_COMPLETE", reason: "PRIVATE_CANARY" },
  ],
  samples: [{ time: Date.now() - 2000, severity: "WARN", message: "PRIVATE_CANARY" }],
  series: [
    {
      id: "errors",
      times: [new Date(Date.now() - 60000).toISOString()],
      values: [2],
      label: "PRIVATE_CANARY",
    },
  ],
});

function fake() {
  const requests: { url: string; init: RequestInit; frame: any }[] = [];
  const profiles: string[] = [];
  const state = {
    observation: cached as StatusView | undefined,
    value: live(),
    status: "success",
    invalidate: false,
  };
  const owner: CloudOwner = {
    targets: () => [target],
    preferences: { read: () => ({ profiles: {}, deployment }) },
    observer: {
      cachedStatus: (p, d, r) =>
        p === profile && d === deployment && r === region ? state.observation : undefined,
    },
    cloudTransport: {
      async credentials(p) {
        profiles.push(p);
        if (state.invalidate) state.observation = undefined;
        return { accessKeyId: "FAKE_KEY", secretAccessKey: "FAKE_SECRET", sessionToken: "FAKE_SESSION" };
      },
      async http(url, init) {
        const frame = JSON.parse(String(init.body));
        requests.push({ url, init, frame });
        const envelope = (result: unknown) => Response.json({ jsonrpc: "2.0", id: frame.id, result });
        if (frame.method === "initialize")
          return envelope({ protocolVersion: "2025-06-18", capabilities: { tools: {} } });
        if (frame.method === "notifications/initialized") return new Response(null, { status: 202 });
        if (frame.method === "tools/list")
          return envelope({
            tools: [
              {
                name: "aws___run_script",
                inputSchema: { type: "object", properties: { code: { type: "string" } }, required: ["code"] },
              },
            ],
          });
        if (frame.method === "tools/call")
          return envelope({
            content: [
              {
                type: "text",
                text: JSON.stringify({
                  status: state.status,
                  return_value: state.value,
                  stdout: "PRIVATE_CANARY",
                  stderr: "PRIVATE_CANARY",
                }),
              },
            ],
          });
        throw new Error("Unexpected request");
      },
    },
  };
  return { owner, profiles, requests, state };
}

const signal = new AbortController().signal;
test("cloud gateway signs only host-built scoped reads and replays projected evidence offline", async (t) => {
  const fixture = await taskBoard();
  t.after(fixture.dispose);
  const { snapshot } = fixture;
  const { owner, profiles, requests, state } = fake();
  const gateway = new ConversationGateway({ snapshot: () => snapshot, deploy: owner });
  const context = capture(snapshot, "prod");
  const selected = { requestId: randomUUID(), groups: ["cloud"], skills: [], cloud: binding };
  const events: unknown[] = [];
  const chat = gateway.open(selected, context, {}, signal, (e) => events.push(e));
  assert.deepEqual(
    chat.tools.map((t) => t.name),
    ["cloud_stack", "cloud_logs", "cloud_metrics"],
  );
  const list = await chat.call("cloud_stack", {});
  assert.match(JSON.stringify(list), /"provenance":"cached"/);
  assert.match(JSON.stringify(list), /BoardProdCompute/);
  for (const [tool, args] of [
    ["aws___run_script", { code: "PRIVATE_CANARY" }],
    ["cloud_stack", { stack, profile: "PRIVATE_CANARY" }],
    ["cloud_logs", { stack, logicalId: "BoardLogs", logGroupName: "PRIVATE_CANARY" }],
  ] as const) {
    assert.match(JSON.stringify(await chat.call(tool, args)), /Tool or arguments unavailable/);
  }
  assert.equal(profiles.length, 0);
  const current = await chat.call("cloud_stack", { stack });
  assert.match(JSON.stringify(current), /"provenance":"observed-cloud"/);
  assert.match(JSON.stringify(current), /BoardHandler/);
  assert.doesNotMatch(JSON.stringify(current), /Injected|Unrelated/);
  const logArgs = { stack, logicalId: "BoardLogs" };
  assert.match(JSON.stringify(await chat.call("cloud_logs", logArgs)), /WARN/);
  const metricArgs = { stack, logicalId: "BoardHandler" };
  const points = await chat.call("cloud_metrics", metricArgs);
  assert.match(JSON.stringify(points), /"metric":"Errors".*"sum":2/);
  assert.deepEqual(profiles, [profile, profile, profile]);
  assert.equal(requests.length, 12);
  requests.forEach(({ url, init }) => {
    assert.equal(url, "https://aws-mcp.us-west-2.api.aws/mcp");
    assert.equal(init.redirect, "error");
    const headers = new Headers(init.headers);
    assert.match(
      headers.get("authorization")!,
      /^AWS4-HMAC-SHA256 Credential=FAKE_KEY\/\d{8}\/us-west-2\/aws-mcp\/aws4_request,.*Signature=[a-f0-9]{64}$/,
    );
    assert.equal(headers.get("x-amz-security-token"), "FAKE_SESSION");
    assert.doesNotMatch(String(init.body), /FAKE_SECRET|FAKE_SESSION|fixture-only/);
  });
  const scripts = requests
    .filter((r) => r.frame.method === "tools/call")
    .map(({ frame }) => {
      assert.equal(frame.params.name, "aws___run_script");
      assert.deepEqual(Object.keys(frame.params.arguments), ["code"]);
      return frame.params.arguments.code as string;
    });
  const operations = scripts.map((s) => Array.from(s.matchAll(/operation_name="(\w+)"/g), (m) => m[1]));
  const base = ["GetCallerIdentity", "DescribeStacks", "ListStackResources"];
  assert.deepEqual(operations, [
    [...base, "DescribeStackEvents"],
    [...base, "FilterLogEvents"],
    [...base, "GetMetricData"],
  ]);
  assert.ok(scripts.every((s) => s.includes(actor) && s.includes(appId) && s.includes("raise ValueError()")));
  assert.ok(scripts[1]!.includes(stackId) && scripts[1]!.includes('"/aws/lambda/PRIVATE_CANARY"'));
  assert.ok(scripts[2]!.includes(stackId) && scripts[2]!.includes('"BoardProd-Function-PRIVATE_CANARY"'));
  state.observation = undefined;
  const replay = gateway.open({ ...selected, replay: true }, context, {}, signal, (e) => events.push(e));
  assert.deepEqual(await replay.call("cloud_metrics", metricArgs), points);
  assert.match(JSON.stringify(await replay.call("cloud_stack", { stack: "Other" })), /No recorded result/);
  assert.equal(requests.length, 12);
  assert.equal(profiles.length, 3);
  assert.doesNotMatch(
    JSON.stringify(events),
    /PRIVATE_CANARY|123456789012|fixture-only|FAKE_|arn:aws|run_script/,
  );
  assert.throws(() => gateway.open({ ...selected, requestId: randomUUID() }, context, {}, signal));
  assert.throws(() =>
    gateway.open({ ...selected, replay: true, cloud: { ...binding, profile: "other" } }, context, {}, signal),
  );
  assert.deepEqual(
    cloudTools(undefined, undefined, undefined, { ...snapshot.models.prod, targets: [], resources: [] }).map(
      (t) => t.name,
    ),
    ["cloud_stack"],
  );
});

test("cloud reads reject mismatched selection, unowned resources, cancellation and invalidation before HTTP", async () => {
  const { owner, state, profiles, requests } = fake();
  const tools = cloudTools(owner, binding, "prod");
  assert.equal(tools.length, 3);
  assert.equal(isCloudBinding({ ...binding, code: "read" }), false);
  assert.equal(isCloudBinding({ ...binding, region: "ap-southeast-9" }), false);
  assert.equal(isCloudBinding({ ...binding, observedAt: "yesterday" }), false);
  for (const change of [
    { profile: "elsewhere" },
    { region: "us-east-1" },
    { deployment: "other" },
    { account: "000000000000" },
    { observedAt: new Date(0).toISOString() },
  ])
    assert.equal(cloudTools(owner, { ...binding, ...change }, "prod").length, 0);
  assert.equal(cloudTools(owner, binding, "dev").length, 0);
  const [stackRead, logs] = tools;
  await assert.rejects(async () => stackRead!.read({ stack: '"); evil()' }, signal));
  await assert.rejects(async () => stackRead!.read({ stack }, AbortSignal.abort()));
  await assert.rejects(async () => logs!.read({ stack, logicalId: "BoardLogs" }, signal));
  assert.equal(profiles.length, 0);
  state.invalidate = true;
  await assert.rejects(async () => stackRead!.read({ stack }, signal));
  assert.equal(requests.length, 0);
  state.observation = {
    ...cached,
    detail: { ...cached.detail!, stacks: [{ ...tagged, evidence: "output" }] },
  };
  assert.equal(cloudTools(owner, binding, "prod").length, 0);
  state.observation = { ...cached, detail: { ...cached.detail!, appId: randomUUID() } };
  assert.equal(cloudTools(owner, binding, "prod").length, 0);
});

test("live AWS identity, stack lineage and ownership must agree throughout a read", async () => {
  const { owner, state, requests } = fake();
  const [stackRead, logs] = cloudTools(owner, binding, "prod");
  const read = async () => stackRead!.read({ stack }, signal);
  state.status = "pending";
  await assert.rejects(read);
  state.status = "success";
  state.value.actor = actor + "/other";
  await assert.rejects(read);
  state.value = live();
  state.value.stack.Tags[0]!.Value = "other";
  await assert.rejects(read);
  state.value = live();
  state.value.stack.StackId = stackId.replace(account, "000000000000");
  await assert.rejects(read);
  state.value = live();
  await read();
  const count = requests.length;
  for (const logicalId of ["Injected", "BoardHandler", "Unknown"])
    await assert.rejects(async () => logs!.read({ stack, logicalId }, signal));
  assert.equal(requests.length, count);
  state.value.resources[1]!.physical = "another";
  await assert.rejects(async () => logs!.read({ stack, logicalId: "BoardLogs" }, signal));
});

test("cachedStatus peeks only completed, matching and unexpired fake Deploy observations", async (t) => {
  let now = 1000,
    runs = 0;
  t.mock.method(Date, "now", () => now);
  const env = {
    AWS_CONFIG_FILE: join(testProjectRoot, ".fake-aws-config"),
    AWS_SHARED_CREDENTIALS_FILE: join(testProjectRoot, ".fake-aws-credentials"),
  };
  const observer = new AwsObserver(
    new Tools(testProjectRoot, env),
    async () => {
      runs++;
      return { code: 0, stdout: JSON.stringify(cached), stderr: "" };
    },
    env,
  );
  t.after(() => observer.dispose());
  const peek = () => observer.cachedStatus(profile, deployment, region);
  assert.equal(peek(), undefined);
  assert.equal(runs, 0);
  const first = observer.status(profile, deployment, region);
  assert.equal(peek(), undefined);
  await first;
  assert.deepEqual(peek(), cached);
  assert.equal(observer.cachedStatus(profile, deployment, "us-east-1"), undefined);
  now += CLOUD_OBSERVATION_TTL;
  assert.equal(peek(), undefined);
  assert.equal(runs, 1);
  await observer.status(profile, deployment, region);
  observer.invalidate(profile);
  assert.equal(peek(), undefined);
  assert.equal(runs, 2);
});
