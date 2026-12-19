import { createRequire } from "node:module";
import { cliCredentialProvider, type CliAwsCredentialIdentity } from "aws-studio/cli/aws-connections";
import {
  DEPLOYMENT_OUTPUT_DESCRIPTION,
  FRAMEWORK_OWNER,
  IDENTITY_TAGS,
  stackEvidence,
  type ObservedStack,
} from "aws-studio/deploy";
import { cloudScope, isCloudBinding, type Scope, type Binding } from "../../shared/agent-cloud";
import type { Mode, ModeModel } from "../../shared/model";
import type { DeployService } from "../deploy/service";
import { awsRead, type AwsHttp } from "./aws-mcp";
import { safeText, stringField, type Evidence, type Tool } from "./tools";

export { isCloudBinding };
export interface CloudOwner {
  targets: DeployService["targets"];
  preferences: Pick<DeployService["preferences"], "read">;
  observer: Pick<DeployService["observer"], "cachedStatus">;
  /** The offline test transport replaces both host credentials and HTTP as a unit. */
  cloudTransport?: {
    credentials(profile: string, signal: AbortSignal): Promise<CliAwsCredentialIdentity>;
    http: AwsHttp;
  };
}

const status = (s: unknown): s is string => typeof s === "string" && /^[A-Z_]{1,80}$/.test(s);
const visible = (s: string) => !/\d{12}/.test(s) && safeText(s) === s;
const logical = (s: unknown): s is string =>
  typeof s === "string" && /^[A-Za-z][A-Za-z0-9]{0,254}$/.test(s) && visible(s);
const unavailable = (): never => {
  throw new Error("Cloud evidence unavailable.");
};

/** The browser supplies a reference to an observation, never its stack allowlist.
 * Use the same mode/target preference as Deploy and only adopt matching lineage. */
function scope(owner: CloudOwner, binding: Binding, mode: Mode) {
  const preferred = owner.preferences.read().deployment;
  const targets = owner.targets().filter((t) => t.mode === mode);
  const target = targets.find((t) => t.name === preferred) ?? targets[0];
  const cached = owner.observer.cachedStatus(binding.profile, binding.deployment, target?.region);
  return cloudScope(target, cached, binding, mode, visible);
}

/** Resolve Smithy from Studio's own framework dependency, never the open project's pin. */
async function transport(
  owner: CloudOwner,
  b: Binding,
  signal: AbortSignal,
  check: () => void,
): Promise<AwsHttp> {
  signal.throwIfAborted();
  check();
  const host = createRequire(createRequire(import.meta.url).resolve("aws-studio/cli"));
  const { SignatureV4 } = host("@smithy/signature-v4") as typeof import("@smithy/signature-v4");
  const { Hash } = host("@smithy/hash-node") as typeof import("@smithy/hash-node");
  const fake = owner.cloudTransport;
  const credentials = fake
    ? await fake.credentials(b.profile, signal)
    : await cliCredentialProvider(b.profile, { signal, timeoutMs: 5000 })();
  const signer = new SignatureV4({
    credentials,
    service: "aws-mcp",
    region: b.region,
    sha256: Hash.bind(null, "sha256"),
  });
  return async (url, init) => {
    if (
      url !== `https://aws-mcp.${b.region}.api.aws/mcp` ||
      init.method !== "POST" ||
      init.redirect !== "error"
    )
      return unavailable();
    const endpoint = new URL(url);
    const signed = await signer.sign({
      method: "POST",
      protocol: endpoint.protocol,
      hostname: endpoint.hostname,
      path: endpoint.pathname,
      headers: { ...(init.headers as Record<string, string>), host: endpoint.host },
      body: init.body,
    });
    init.signal?.throwIfAborted();
    check();
    return (fake ? fake.http : fetch)(url, { ...init, headers: signed.headers });
  };
}

const LOGS = "AWS::Logs::LogGroup";
const LAMBDA = "AWS::Lambda::Function";
const metrics = ["Invocations", "Errors", "Throttles"];
const complete = ["CREATE_COMPLETE", "UPDATE_COMPLETE", "IMPORT_COMPLETE"];
type Resource = { logicalId: string; physical: string; type: typeof LOGS | typeof LAMBDA };
type Live = {
  actor: string;
  stack: ObservedStack;
  resources: Resource[];
  events?: { logicalId: string; status: string; time: string }[];
  samples?: { time: number; severity: string }[];
  series?: { id: string; values: number[]; times: string[] }[];
};
type Pinned = Resource & { stackId: string };

/** Closed Python templates for the managed AWS MCP sandbox. Only data from the
 * host's verified observation / prior verified stack and a host clock is encoded.
 * No provider commands, expressions, physical IDs, query text or regions. */
function script(b: Binding, s: Scope, name: string, end: number, pinned?: Pinned) {
  const json = JSON.stringify;
  const region = json(b.region);
  const tags = {
    [IDENTITY_TAGS.owner]: FRAMEWORK_OWNER,
    [IDENTITY_TAGS.appId]: s.appId,
    [IDENTITY_TAGS.stage]: s.stage,
    [IDENTITY_TAGS.mode]: s.mode,
    [IDENTITY_TAGS.deployment]: b.deployment,
  };
  const start = end - 900_000;
  const verify = `caller = await call_boto3(service_name="sts", operation_name="GetCallerIdentity", params={}, region_name=${region})
if caller["Arn"] != ${json(s.actor)} or caller["Account"] != ${json(b.account)}:
    raise ValueError()
stack = (await call_boto3(service_name="cloudformation", operation_name="DescribeStacks", params={"StackName":${json(pinned?.stackId ?? name)}}, region_name=${region}))["Stacks"][0]
expected = ${json(tags)}
tags = {t["Key"]:t["Value"] for t in stack.get("Tags", [])}
if stack["StackName"] != ${json(name)} or not stack["StackId"].startswith(${json(arnPrefix(b, name))}) or any(tags.get(k) != v for k,v in expected.items()):
    raise ValueError()
owned = await call_boto3(service_name="cloudformation", operation_name="ListStackResources", params={"StackName":stack["StackId"]}, region_name=${region})
resources = [{"logicalId":r["LogicalResourceId"], "type":r["ResourceType"], "physical":r["PhysicalResourceId"]} for r in owned["StackResourceSummaries"] if r["ResourceType"] in ${json([LAMBDA, LOGS])} and r["ResourceStatus"] in ${json(complete)}]
identity = {k:stack[k] for k in ["StackId", "StackName", "StackStatus"]}
identity["Tags"] = [t for t in stack["Tags"] if t["Key"] in expected]
identity["Outputs"] = [o for o in stack.get("Outputs",[]) if o.get("Description") == ${json(DEPLOYMENT_OUTPUT_DESCRIPTION)}]
result = {"actor":caller["Arn"], "stack":identity, "resources":resources}
`;
  if (!pinned)
    return (
      verify +
      `events = await call_boto3(service_name="cloudformation", operation_name="DescribeStackEvents", params={"StackName":stack["StackId"]}, region_name=${region})
result["events"] = [{"logicalId":e["LogicalResourceId"], "status":e["ResourceStatus"], "time":str(e["Timestamp"])} for e in events["StackEvents"][:12]]
result`
    );
  const { stackId, ...resource } = pinned;
  const guard =
    verify +
    `if stack["StackId"] != ${json(stackId)} or ${json(resource)} not in resources:
    raise ValueError()
`;
  if (pinned.type === LOGS) {
    const params = { logGroupName: pinned.physical, limit: 30, startTime: start, endTime: end };
    return (
      guard +
      `logs = await call_boto3(service_name="logs", operation_name="FilterLogEvents", params=${json(params)}, region_name=${region})
result["samples"] = [{"time":e["timestamp"], "severity":next((x for x in ["ERROR","WARN","INFO","DEBUG"] if x in e["message"].upper()),"OTHER")} for e in logs["events"][:30]]
result`
    );
  }
  const params = {
    StartTime: new Date(start).toISOString(),
    EndTime: new Date(end).toISOString(),
    MetricDataQueries: metrics.map((MetricName) => ({
      Id: MetricName.toLowerCase(),
      MetricStat: {
        Metric: {
          Namespace: "AWS/Lambda",
          MetricName,
          Dimensions: [{ Name: "FunctionName", Value: pinned.physical }],
        },
        Stat: "Sum",
        Period: 300,
      },
    })),
  };
  return (
    guard +
    `metrics = await call_boto3(service_name="cloudwatch", operation_name="GetMetricData", params=${json(params)}, region_name=${region})
result["series"] = [{"id":m["Id"],"values":m["Values"][:4],"times":[str(t) for t in m["Timestamps"][:4]]} for m in metrics["MetricDataResults"] if m.get("StatusCode") == "Complete"]
result`
  );
}
function arnPrefix(b: Binding, name: string) {
  return `arn:aws:cloudformation:${b.region}:${b.account}:stack/${name}/`;
}

function verifyLive(payload: unknown, b: Binding, s: Scope, name: string, pinned?: Pinned) {
  const envelope = payload as { status?: string; return_value?: Live };
  const value = envelope?.return_value;
  if (
    !value ||
    !["success", "completed"].includes(envelope.status ?? "") ||
    value.actor !== s.actor ||
    !value.stack ||
    !Array.isArray(value.resources)
  )
    return unavailable();
  const stack = value.stack;
  const prefix = arnPrefix(b, name);
  const { evidence, problem, identity } = stackEvidence(stack);
  if (
    problem ||
    evidence !== "tags" ||
    identity?.deployment !== b.deployment ||
    identity.appId !== s.appId ||
    identity.stage !== s.stage ||
    identity.mode !== s.mode ||
    identity.region !== b.region ||
    identity.account !== b.account ||
    stack.StackName !== name ||
    !status(stack.StackStatus) ||
    !stack.StackId?.startsWith(prefix) ||
    !/^[a-zA-Z0-9-]{1,128}$/.test(stack.StackId.slice(prefix.length))
  )
    return unavailable();
  const resources = value.resources.flatMap(({ logicalId, type, physical }): Resource[] =>
    logical(logicalId) &&
    typeof physical === "string" &&
    ((type === LOGS && /^[A-Za-z0-9.\/#_-]{1,512}$/.test(physical)) ||
      (type === LAMBDA && /^[A-Za-z0-9_-]{1,64}$/.test(physical)))
      ? [{ logicalId, type, physical }]
      : [],
  );
  if (
    pinned &&
    (stack.StackId !== pinned.stackId ||
      !resources.some(
        (r) => r.logicalId === pinned.logicalId && r.type === pinned.type && r.physical === pinned.physical,
      ))
  )
    return unavailable();
  return { ...value, resources, stackId: stack.StackId, status: stack.StackStatus };
}

export function cloudTools(owner?: CloudOwner, binding?: Binding, mode?: Mode, model?: ModeModel): Tool[] {
  const current = () =>
    owner && binding && mode && isCloudBinding(binding) ? scope(owner, binding, mode) : undefined;
  const initial = current();
  if ((owner || binding || mode) && !initial) return [];
  const canMetric = !model || model.targets.some((t) => t.lanes.cloud && t.compute.kind === "lambda");
  const canLog =
    !model ||
    model.targets.some((t) => t.lanes.cloud) ||
    model.resources.some((r) => !r.absent && /LogGroup/.test(r.typeText ?? ""));
  const members = new Map<string, Pinned[]>();
  async function read(
    stackName: string | undefined,
    signal: AbortSignal,
    type?: Resource["type"],
    id?: string,
  ): Promise<Evidence> {
    signal.throwIfAborted();
    if (!initial || !owner || !binding) return unavailable();
    const check = () => {
      if (JSON.stringify(current()) !== JSON.stringify(initial)) return unavailable();
    };
    check();
    if (!stackName && !type)
      return {
        provenance: "cached",
        observedAt: binding.observedAt,
        rows: initial.stacks.map((s) => ({ stack: s.name, status: s.status })),
        omitted: ["Only verified tagged stacks. Supply stack for a live read."],
      };
    const stack = initial.stacks.find((s) => s.name === stackName)?.name;
    if (!stack) return unavailable();
    const pinned = members.get(stack)?.find((r) => r.type === type && r.logicalId === id);
    if (type && !pinned) return unavailable();
    const signed = await transport(owner, binding, signal, check);
    const end = Date.now();
    const code = script(binding, initial, stack, end, pinned);
    const payload = await awsRead(
      { name: "aws___run_script", region: binding.region, args: { code }, signed },
      signal,
    );
    check();
    const live = verifyLive(payload, binding, initial, stack, pinned);
    const observed = { provenance: "observed-cloud" as const, observedAt: new Date().toISOString() };
    if (!pinned) {
      if (!Array.isArray(live.events)) return unavailable();
      const owned = live.resources.filter((r) => (r.type === LOGS ? canLog : canMetric));
      members.set(
        stack,
        owned.map((r) => ({ ...r, stackId: live.stackId })),
      );
      const events = live.events
        .slice(0, 12)
        .flatMap((e) =>
          logical(e.logicalId) && status(e.status) && Number.isFinite(Date.parse(e.time))
            ? [{ event: e.logicalId, status: e.status, time: new Date(e.time).toISOString() }]
            : [],
        );
      return {
        ...observed,
        rows: [
          { stack, status: live.status },
          ...owned.map(({ type, logicalId }) => ({ type, logicalId })),
          ...events,
        ],
        omitted: [
          "Only eligible first-page resources and up to 12 recent events. Physical IDs, reasons and outputs omitted.",
        ],
      };
    }
    const window = {
      stack,
      logicalId: pinned.logicalId,
      start: new Date(end - 900_000).toISOString(),
      end: new Date(end).toISOString(),
    };
    if (type === LOGS) {
      if (!Array.isArray(live.samples)) return unavailable();
      const rows = live.samples
        .slice(0, 30)
        .flatMap((e) =>
          Number.isSafeInteger(e.time) &&
          e.time >= end - 900_000 &&
          e.time <= end &&
          ["ERROR", "WARN", "INFO", "DEBUG", "OTHER"].includes(e.severity)
            ? [{ time: new Date(e.time).toISOString(), severityHint: e.severity }]
            : [],
        );
      return {
        ...observed,
        rows: [window, ...rows],
        omitted: [
          "First page, at most 30 events. Severity inferred from keywords. No messages or stream names.",
        ],
      };
    }
    if (!Array.isArray(live.series)) return unavailable();
    const rows = live.series.slice(0, 3).flatMap((m) => {
      const metric = metrics.find((name) => name.toLowerCase() === m.id);
      if (!metric || !Array.isArray(m.times) || !Array.isArray(m.values)) return [];
      return m.times.slice(0, 4).flatMap((time, i) => {
        const start = Date.parse(time),
          sum = m.values[i];
        return start >= end - 1_200_000 && start <= end && Number.isSafeInteger(sum) && sum >= 0
          ? [{ metric, start: new Date(start).toISOString(), sum }]
          : [];
      });
    });
    return {
      ...observed,
      rows: [window, ...rows],
      omitted: ["Five-minute Lambda sums. Complete series only. Missing points do not imply zero."],
    };
  }
  const stack = stringField(128);
  const tools: Tool[] = [
    {
      name: "cloud_stack",
      description:
        "List cached tagged stacks, or supply a listed stack for live status, recent events and eligible logical IDs.",
      properties: { stack },
      read: ({ stack }, signal) => read(stack, signal),
    },
  ];
  const properties = { stack, logicalId: stringField(255) },
    required = ["stack", "logicalId"];
  if (canLog)
    tools.push({
      name: "cloud_logs",
      description:
        "Read 15 minutes of event times and severity hints for a LogGroup returned by cloud_stack. No message text.",
      properties,
      required,
      read: ({ stack, logicalId }, signal) => read(stack, signal, LOGS, logicalId),
    });
  if (canMetric)
    tools.push({
      name: "cloud_metrics",
      description:
        "Read 15 minutes of Lambda invocation, error and throttle sums for a Function returned by cloud_stack.",
      properties,
      required,
      read: ({ stack, logicalId }, signal) => read(stack, signal, LAMBDA, logicalId),
    });
  return tools;
}
