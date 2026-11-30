import { createHash, randomUUID } from "node:crypto";
import { linkSync, rmSync } from "node:fs";
import path from "node:path";
import ts from "typescript";
import { ensurePrivateDirectory, writePrivateFileSync } from "aws-studio/cli/private-files";
import { INTERFACE_ENDPOINT_SERVICES } from "aws-studio/config";
import type { BatchPlanResponse, DraftEdit, InspectorDraftErrorReport } from "../../shared/api";
import type { CreationKind } from "../../shared/creation";
import type { Diagnostic, Lanes, ModeModel, ModelEdge, Placement, Snapshot } from "../../shared/model";
import { gatewaysOf } from "../../shared/gateways";

export interface InspectorDraftErrorInput {
  readonly edits: readonly DraftEdit[];
  readonly snapshot?: Snapshot;
  readonly revision: string;
  readonly plan?: Pick<BatchPlanResponse, "planId" | "changes" | "preflight" | "removalIssues" | "renameIssues">;
  readonly proposedModels?: Snapshot["models"];
  readonly error?: unknown;
  readonly changes?: BatchPlanResponse["changes"];
}

const DIRECTORY = ".cache/framework-studio/inspector-draft-errors";
const ENDPOINTS = new Set<string>([...INTERFACE_ENDPOINT_SERVICES, "s3", "dynamodb"]);
const LIMIT = { edits: 100, files: 48, lines: 24, diagnostics: 24, resources: 80, edges: 144, bytes: 384 * 1024 };

const PRIVATE_IDENTIFIER = /(?:\b(?:AKIA|ASIA)[A-Z0-9]{16}\b|\d{12}|(?:api[_-]?key|access[_-]?token|password|passwd|credential|private[_-]?key)[_=:./-]|(?:sk|ghp|github_pat)[-_][A-Za-z0-9_-]{12,}|eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.)/i;
const id = (value: unknown) => typeof value === "string" && /^[A-Za-z0-9_$*{}/.:-]{1,180}$/.test(value)
  && !value.startsWith("/") && !/^(?:[A-Za-z]:\/|arn:)|:\/\/|(?:^|\/)\.\.(?:\/|$)/i.test(value) && !PRIVATE_IDENTIFIER.test(value) ? value : undefined;
const ids = (values: readonly unknown[]) => values.slice(0, 100).flatMap(value => id(value) ?? []);
const vpc = (value?: string | null) => value ? `island:vpc:${value}` : undefined;
const database = (value?: string) => value ? `database:${value}` : undefined;
const zone = (value: string) => `private-zone:${value}`;
const fingerprint = (value: string) => createHash("sha256").update(value).digest("hex").slice(0, 16);

function sourceFile(file: string): string | undefined {
  const relative = file.replaceAll("\\", "/");
  if (relative.length > 200 || !/^[A-Za-z0-9_.@/-]+$/.test(relative) || relative.startsWith("/") || relative.split("/").some(part => !part || part.startsWith(".") || part === "node_modules") || PRIVATE_IDENTIFIER.test(relative)) return undefined;
  return relative;
}

function site(location?: Diagnostic["location"]) {
  const file = location && sourceFile(location.file);
  return file ? { file, line: location.line, column: location.column } : undefined;
}

/** Diagnostics can interpolate arbitrary inputs. Persist recognizable failure patterns only. */
function reason(message: string): string {
  const typeScript = /\bTS\d{4,5}(?=:|\b)/.exec(message)?.[0];
  if (typeScript) return `TypeScript validation failed with ${typeScript}.`;
  if (/\bapiGatewayDeclaration\)?,? is not a function\b/.test(message)) return "apiGatewayDeclaration is not a function.";
  if (/\bis not a function\b/.test(message)) return "An evaluated function is unavailable.";
  if (/\binterfaceEndpoints\b/.test(message)) {
    const service = [...message.matchAll(/"([a-z0-9.-]+)"/g)].map(match => match[1]!).find(value => ENDPOINTS.has(value));
    if (/not an AWS interface endpoint service/.test(message)) return `Unrecognized VPC interface endpoint service.${service ? ` Known service mentioned by validation is ${service}.` : ""}`;
    if (/twice/.test(message)) return `Duplicate VPC interface endpoint${service ? ` ${service}` : ""}.`;
    if (/through its gateway endpoint/.test(message)) return `Use the gateway endpoint for ${service ?? "this service"}.`;
    return "VPC interface endpoint settings failed validation.";
  }
  if (message === "An inspector edit must preserve workload target and construct identities.") return message;
  if (/\bchanged (?:during|since|after)\b|\bstale\b/i.test(message)) return "Source or snapshot revision changed during review.";
  if (/\bconfiguration errors\b/i.test(message)) return "Configuration has errors before this review.";
  if (/\b(?:disconnect|reassign|workflow.+in source)\b/i.test(message)) return "An incoming reference or workflow step needs a source edit first.";
  if (/\bnot (?:supported|editable)\b|\bcomputed\b|\bliteral\b/i.test(message)) return "The current declaration shape is unsupported by this editor.";
  if (/\b(?:blocked|dependent|dependencies|referenced|used by)\b/i.test(message)) return "A dependency or source relationship blocks the edit.";
  if (/\bprotected\b|\bownership\b|\bmaintains\b/i.test(message)) return "Source ownership protects the declaration.";
  if (/\bno (?:source )?changes\b/i.test(message)) return "The draft has no changes to review.";
  if (/\b(?:cannot find|could not resolve|module not found)\b/i.test(message)) return "A referenced module or declaration could not be resolved.";
  if (/\b(?:does not exist|unknown|not registered)\b/i.test(message)) return "The editor could not find a required resource or setting.";
  if (/\b(?:timed out|timeout)\b/i.test(message)) return "Evaluation or generation timed out.";
  return "Additional diagnostic text was withheld because it may contain private values.";
}

const diagnostic = (entry: Diagnostic) => ({ severity: entry.severity, stage: entry.stage, entity: id(entry.entity), source: site(entry.location), message: reason(entry.message) });

const CHOICE_VALUES = new Set("both dev prod local-only cloud-only none inherit present absent required optional public private isolated arm64 x86_64 nodejs22 nodejs24 http webSocket websocket agentcore event zip image POST GET PUT PATCH DELETE HEAD OPTIONS * Allow Deny create update remove existing framework developer true false".split(" "));
const REF_KEYS = new Set("target destination entity resource bindingResource consumer existingTarget network vpc database gateway authorizerResource service event id".split(" "));
const ID_LISTS = new Set(["gateways", "tools", "steps", "vpcIds", "allowFrom"]);
const SHAPE_KEYS = new Set("kind field intent request settings modes dev prod requirements enabled inherit present required localReplay auth head zones ipv6 nat s3 dynamodb cidr cpu memory timeout port actions effect statement statements resources operation managedBy connection route path edge bindings adapter method category protocol implementation runtime architecture subnet deploy directory when values value deleteImplementation previous maximumConcurrency scaling connectionType visibility recordCount type allowUnauthenticated".split(" "));
const HIDDEN_KEYS = new Set("description title access tags name source scope grantArguments previousGrant variable bindingVariable envName consumerVariable secretEnvName fromEnv privateDefault default defaultValue authoredValue equals code text template issuer clientId scopes metadataUrl readPrefix readBucketArn records mappings choices".split(" "));

/** Retain the shape of typed requests with an allowlist for persisted values. */
function requestValue(value: unknown, key = "", depth = 0): unknown {
  if (value === undefined || depth > 5) return undefined;
  if (HIDDEN_KEYS.has(key)) return { withheld: true, ...(Array.isArray(value) ? { count: value.length } : {}) };
  if (REF_KEYS.has(key) || key === "route") return value === null ? null : id(value);
  if (key === "endpoints") return Array.isArray(value) ? value.slice(0, 150).map(entry => typeof entry === "string" && ENDPOINTS.has(entry) ? entry : "[unrecognized service]") : undefined;
  if (key === "cidr") return typeof value === "string" && /^(?:10\.|172\.(?:1[6-9]|2\d|3[01])\.|192\.168\.)[\d.]+\/\d{1,2}$/.test(value) ? value : undefined;
  if (key === "directory") return typeof value === "string" && value.startsWith("compute/") ? sourceFile(value) : undefined;
  if (key === "path") return routePath(value);
  if (key === "field") return id(value);
  if (key === "edge") return value === undefined ? undefined : "selected source edge";
  if (Array.isArray(value)) {
    if (ID_LISTS.has(key) || key === "resources") return ids(value);
    return value.slice(0, 20).map(entry => requestValue(entry, key, depth + 1));
  }
  if (value && typeof value === "object") {
    return Object.fromEntries(Object.entries(value).filter(([name]) => REF_KEYS.has(name) || SHAPE_KEYS.has(name) || HIDDEN_KEYS.has(name) || ID_LISTS.has(name) || name === "endpoints")
      .slice(0, 48).map(([name, entry]) => [name, requestValue(entry, name, depth + 1)]));
  }
  if (value === null || typeof value === "boolean" || typeof value === "number" && Number.isFinite(value) && Math.abs(value) < 1e9) return value;
  if (typeof value !== "string") return undefined;
  if (key === "actions" && /^[a-z0-9-]{1,30}:[A-Z*][A-Za-z0-9*]{0,60}$/.test(value)) return value;
  if (["kind", "adapter", "connection", "operation"].includes(key)) return id(value);
  return CHOICE_VALUES.has(value) ? value : "[value withheld]";
}

function routePath(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  if (value === "/") return value;
  if ((value.startsWith("/") && id(value.slice(1))) || (value.startsWith("$") && id(value))) return value;
  return undefined;
}

const creationPrefixes: Partial<Record<CreationKind, string>> = { function: "lambda", route: "lambda", tool: "lambda", input: "resource", secret: "resource", stack: "resource", vpc: "island:vpc" };

function editScope(edit: DraftEdit, native: readonly ModelEdge[]): readonly (string | undefined | null)[] {
  switch (edit.kind) {
    case "field": return [edit.intent.target];
    case "resourceConfig": return [edit.intent.resource, ...Object.keys(edit.intent.requirements)];
    case "network": case "removeNetwork": return [vpc(edit.network)];
    case "placement": return [edit.target, vpc(edit.vpc)];
    case "database": case "removeDatabase": return [database(edit.database)];
    case "databasePlacement": return [database(edit.database), vpc(edit.vpc)];
    case "connection": return [edit.target, edit.destination];
    case "agentGateways": return [edit.target, ...edit.gateways.map(value => `gateway:agentcore:${value}`)];
    case "gatewayTools": return [edit.gateway, ...edit.tools.map(value => `lambda:${value}`)];
    case "gatewayCognito": return [edit.gateway, edit.selection.userPoolId, edit.selection.userPoolClientId];
    case "gatewayLambdaAuthorizer": return [edit.gateway, edit.authorizer];
    case "removeGatewayRoute": return [edit.gateway, edit.route];
    case "privateZone": return [zone(edit.id), ...(edit.operation === "remove" ? [] : edit.settings.vpcIds.map(vpc))];
    case "triggers": return [`lambda:${edit.event}`, ...edit.bindings.map(binding => binding.resource)];
    case "onFailure": return [`lambda:${edit.event}`, edit.value?.destination];
    case "nativeTrigger": return native.filter(edge => edge.id === edit.edge).flatMap(edge => [edge.from, edge.to]);
    case "create": {
      const request = edit.request;
      const kind = request.kind === "gateway" ? `gateway:${request.protocol ?? "agentcore"}` : creationPrefixes[request.kind] ?? request.kind;
      return [`${kind}:${request.id}`, "existingTarget" in request ? request.existingTarget : undefined,
        "gateway" in request ? request.gateway : undefined, "vpc" in request ? vpc(request.vpc) : undefined,
        "bindingResource" in request ? request.bindingResource : undefined, "consumer" in request ? request.consumer : undefined,
        "authorizerResource" in request ? request.authorizerResource : undefined, ...("steps" in request ? request.steps : [])];
    }
    default: return ["target" in edit ? edit.target : "gateway" in edit ? edit.gateway : "entity" in edit ? edit.entity : "route" in edit ? edit.route : undefined];
  }
}

const lanes = ({ deploy, local, cloud, dev, prod, when }: Lanes) => ({ deploy, local, cloud, dev, prod, when: when && { resource: id(when.resource), dev: when.dev, prod: when.prod } });
const placement = (value: Placement) => value.kind === "vpc" ? { kind: value.kind, networkId: id(value.networkId), subnet: value.subnet, egress: { ipv4: value.egress.ipv4, ipv6: value.egress.ipv6 }, dualStack: value.dualStack } : { kind: value.kind };

/** Include graph neighbours and structural placement, without copying raw model properties. */
function graphContext(model: ModeModel, scope: ReadonlySet<string>, native: readonly ModelEdge[] = []) {
  const structural = [
    ...model.targets.flatMap(target => target.placement.kind === "vpc" ? [{ from: target.ref, to: vpc(target.placement.networkId)!, relation: "placement" }] : []),
    ...(model.managedDatabase ? [{ from: database(model.managedDatabase.id)!, to: vpc(model.managedDatabase.networkId)!, relation: "placement" },
      ...(model.managedDatabase.consumers ?? []).map(consumer => ({ from: consumer.target, to: database(model.managedDatabase!.id)!, relation: "database" }))] : []),
    ...model.routes.flatMap(route => [{ from: route.id, to: route.target, relation: "routes" }, ...(route.gateway ? [{ from: route.gateway, to: route.id, relation: "contains" }] : [])]),
    ...(model.privateHostedZones ?? []).flatMap(entry => entry.vpcIds.map(network => ({ from: zone(entry.id), to: vpc(network)!, relation: "dnsAssociation" }))),
  ];
  const edges = new Map<string, { from: string; to: string; relation: string; source?: ReturnType<typeof site> }>();
  for (const edge of [...model.edges, ...native, ...structural]) {
    if (!scope.has(edge.from) && !scope.has(edge.to)) continue;
    const from = id(edge.from), to = id(edge.to);
    if (!from || !to) continue;
    const key = `${edge.relation}:${from}->${to}`;
    if (!edges.has(key)) edges.set(key, { from, to, relation: edge.relation, source: "source" in edge ? site(edge.source) : undefined });
  }
  const connected = [...edges.values()].slice(0, LIMIT.edges);
  const selected = new Set([...scope, ...connected.flatMap(edge => [edge.from, edge.to])]);
  const known = [
    ...model.targets.filter(target => selected.has(target.ref)).map(target => ({ id: id(target.ref), kind: target.kind, role: target.role, owner: model.ownership?.[target.ref]?.managedBy, lanes: lanes(target.lanes), placement: placement(target.placement), auth: target.auth,
      settings: (model.fields[target.ref] ?? []).slice(0, 16).map(field => ({ field: id(field.field), effective: requestValue(field.effective, "value"), authored: requestValue(field.authored, "value") })) })),
    ...model.routes.filter(route => selected.has(route.id)).map(route => ({ id: id(route.id), kind: route.kind, gateway: id(route.gateway), target: id(route.target), authorizer: id(route.authorizer), auth: route.auth, methods: route.methods })),
    ...gatewaysOf(model).filter(gateway => selected.has(gateway.id)).map(gateway => ({ id: id(gateway.id), kind: "gateway", protocol: gateway.protocol, lanes: lanes(gateway.lanes),
      owner: model.ownership?.[gateway.id]?.managedBy, ...(gateway.protocol === "agentcore" ? { tools: ids(gateway.tools), consumers: ids(gateway.consumers) } : { authorizationEnabled: gateway.authorizationEnabled, authorizer: id(gateway.authorizer), authorizerResource: id(gateway.authorizerResource), routes: ids(gateway.routes) }) })),
    ...model.resources.filter(resource => selected.has(resource.id)).map(resource => ({ id: id(resource.id), kind: resource.kind, nativeKind: resource.nativeKind, absent: resource.absent, required: resource.required, owner: model.ownership?.[resource.id]?.managedBy })),
    ...(model.networks ?? []).filter(network => selected.has(vpc(network.id)!)).map(network => ({ id: id(vpc(network.id)), kind: "vpc", cidr: requestValue(network.cidr, "cidr"), zones: network.zones,
      natGateway: network.natGateway, egressOnlyInternetGateway: network.egressOnlyInternetGateway, builtInProd: network.builtInProd,
      gatewayEndpoints: requestValue(network.gatewayEndpoints, "endpoints"), interfaceEndpoints: requestValue(network.interfaceEndpoints, "endpoints") })),
    ...(model.managedDatabase && selected.has(database(model.managedDatabase.id)!) ? [{ id: id(database(model.managedDatabase.id)), kind: "database", networkId: id(model.managedDatabase.networkId), subnet: model.managedDatabase.subnet, engine: model.managedDatabase.engine }] : []),
    ...(model.privateHostedZones ?? []).filter(entry => selected.has(zone(entry.id))).map(entry => ({ id: id(zone(entry.id)), kind: "private-zone", vpcIds: ids(entry.vpcIds), enabled: entry.enabled, recordCount: entry.records.length })),
  ].filter(resource => resource.id);
  const resources = [...known.filter(resource => scope.has(resource.id!)), ...known.filter(resource => !scope.has(resource.id!))].slice(0, LIMIT.resources);
  return { status: model.status, stale: !!model.stale, resources, connections: connected,
    omitted: { connections: edges.size - connected.length, resources: known.length - resources.length } };
}

const SOURCE_WORDS = new Set("const let export import from return true false undefined null defineNetwork interfaceEndpoints gatewayEndpoints s3 dynamodb cidr name zones natGateway egressOnlyInternetGateway deploy role target tools routes managedBy settings".split(" "));

/** A diagnostic hunk preserves shape and coordinates, not restorable source. */
function sourceLine(line: string): string {
  const text = line.slice(0, 1000);
  const scanner = ts.createScanner(ts.ScriptTarget.Latest, false, ts.LanguageVariant.Standard, text);
  const tokens: string[] = [];
  for (let token = scanner.scan(); token !== ts.SyntaxKind.EndOfFileToken; token = scanner.scan()) {
    const raw = scanner.getTokenText();
    if (token === ts.SyntaxKind.WhitespaceTrivia) { tokens.push(raw); continue; }
    if (SOURCE_WORDS.has(raw) || /^[()[\]{}.,:=;!<>?+*-]$/.test(raw)) { tokens.push(raw); continue; }
    if (token === ts.SyntaxKind.StringLiteral && /^(?:["']).+(?:["'])$/.test(raw) && ENDPOINTS.has(raw.slice(1, -1))) { tokens.push(raw); continue; }
    tokens.push("…");
  }
  return tokens.join("").trimEnd();
}

function changes(files: BatchPlanResponse["changes"]) {
  return files.slice(0, LIMIT.files).map(change => {
    const file = sourceFile(change.file);
    const lines = change.diff.lines.filter(line => line.kind !== "context");
    return { file: file ?? "[path withheld]", operation: change.operation,
      lines: lines.slice(0, LIMIT.lines).map(line => ({ type: line.kind, oldLine: line.oldLine, newLine: line.newLine, ...(file ? { text: sourceLine(line.text) } : {}) })),
      omittedLines: Math.max(0, lines.length - LIMIT.lines) };
  });
}

/** Capture is best effort and cannot alter the editor's refusal or apply semantics. */
export function recordInspectorDraftError(reportRoot: string, input: InspectorDraftErrorInput): InspectorDraftErrorReport | undefined {
  try {
    const { snapshot, proposedModels, plan, error } = input;
    const attempted = input.edits.slice(0, LIMIT.edits);
    const native = snapshot?.source?.cdkLinks?.edges ?? [];
    const scope = new Set(attempted.flatMap(edit => editScope(edit, native)).filter((value): value is string => !!id(value)));
    for (const mode of ["dev", "prod"] as const) for (const entry of plan?.preflight[mode].diagnostics ?? []) {
      if (entry.entity && scope.size < LIMIT.resources && id(entry.entity)) scope.add(entry.entity);
    }
    const files = input.changes ?? plan?.changes ?? [];
    const scopedResources = [...scope].slice(0, LIMIT.resources);
    const sourceLocations = scopedResources.flatMap(resource => {
      const source = site(snapshot?.source.entities?.[resource]?.value);
      return source ? [{ resource, ...source }] : [];
    });
    const timestamp = new Date().toISOString();
    const base = {
      version: 1, timestamp, ...(snapshot && { project: fingerprint(snapshot.repositoryRoot) }), revision: fingerprint(input.revision),
      baselineRevision: snapshot?.revision ? fingerprint(snapshot.revision) : undefined,
      phase: plan ? "validation" : files.length ? "generation-or-validation" : "planning",
      failure: error instanceof Error ? reason(error.message) : error !== undefined ? "The draft review failed." : undefined,
      planId: plan?.planId && /^[a-f0-9-]{36}$/i.test(plan.planId) ? plan.planId : undefined,
      edits: attempted.map(edit => edit.kind === "route" ? { kind: edit.kind, route: id(edit.route), value: routePath(edit.value) ?? "[value withheld]" } : requestValue(edit)), scopedResources, sourceLocations,
      preflight: plan && Object.fromEntries((["dev", "prod"] as const).map(mode => [mode, {
        ok: plan.preflight[mode].ok, diagnostics: plan.preflight[mode].diagnostics.slice(0, LIMIT.diagnostics).map(diagnostic),
      }])),
      removalIssues: plan?.removalIssues?.slice(0, LIMIT.diagnostics).map(reason),
      renameIssues: plan?.renameIssues?.slice(0, LIMIT.diagnostics).map(issue => ({ message: reason(issue.message), source: site(issue.source) })),
    };
    const graph = (models: Snapshot["models"], native?: readonly ModelEdge[]) => ({ dev: graphContext(models.dev, scope, native), prod: graphContext(models.prod, scope, native) });
    const diff = changes(files);
    const report = { ...base, diff, before: snapshot && graph(snapshot.models, native), proposed: proposedModels && graph(proposedModels),
      omitted: { edits: input.edits.length - attempted.length, files: files.length - diff.length } };
    let contents = JSON.stringify(report, null, 2);
    if (Buffer.byteLength(contents) > LIMIT.bytes) contents = JSON.stringify({ ...report, diff: diff.map(({ file, operation }) => ({ file, operation })), truncated: true });
    if (Buffer.byteLength(contents) > LIMIT.bytes) contents = JSON.stringify({ ...base, truncated: true });
    if (Buffer.byteLength(contents) > LIMIT.bytes) contents = JSON.stringify({ version: base.version, timestamp, phase: base.phase, scopedResources: base.scopedResources, truncated: true });
    const directory = path.resolve(reportRoot, DIRECTORY);
    ensurePrivateDirectory(directory);
    const file = path.join(directory, `${timestamp.replace(/[:.]/g, "-")}-${randomUUID()}.json`);
    const temporary = `${file}.tmp`;
    try { writePrivateFileSync(temporary, contents + "\n"); linkSync(temporary, file); }
    finally { rmSync(temporary, { force: true }); }
    return { file };
  } catch { return undefined; }
}
