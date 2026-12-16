import assert from "./support/assert";
import { existsSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import type { BatchPlanResponse, DraftEdit } from "../shared/api";
import type { ModeModel, Snapshot } from "../shared/model";
import { recordInspectorDraftError } from "../server/edits/inspector-draft-errors";

const hidden = "hi87L-acct-private-plaintext";
const repository = "C:/Users/private-person/private-application";
const network = {
  id: "application", cidr: "10.10.0.0/16", zones: 3, name: hidden, natGateway: false,
  egressOnlyInternetGateway: true, gatewayEndpoints: ["s3"], interfaceEndpoints: ["ecr.api"], builtInProd: true,
};
const task = {
  ref: "task:processor", kind: "task", role: "task", lanes: { deploy: "both", cloud: true, dev: false, prod: true, local: true },
  placement: { kind: "vpc", networkId: "application", subnet: "private", egress: { ipv4: false, ipv6: true } },
  environment: [{ name: "TEST_CUSTOM", value: { kind: "literal", value: hidden } }], secrets: [{ name: "SECRET", display: hidden }],
};
const createModel = (mode: ModeModel["mode"], interfaces: readonly string[]): ModeModel => ({
  mode, status: "ok", targets: [task, { ...task, ref: "task:unrelated", placement: { kind: "outside" } }],
  networks: [{ ...network, interfaceEndpoints: interfaces }], routes: [], gateways: [], edges: [], fields: {}, workflows: [], resources: [],
  managedDatabase: { id: "main", networkId: "application", subnet: "isolated", engine: "postgres" },
  privateHostedZones: [{ id: "test-zone", vpcIds: ["application"], enabled: true, name: hidden, records: [] }],
} as unknown as ModeModel);
const snapshot = {
  repositoryRoot: repository, source: { cdkLinks: { edges: [] } },
  models: { dev: createModel("dev", ["ecr.api"]), prod: createModel("prod", ["ecr.api"]) },
} as unknown as Snapshot;
const edit: DraftEdit = { kind: "network", network: "application", settings: { name: hidden, cidr: "10.10.0.0/16", zones: 3, nat: false, ipv6: true, s3: true, dynamodb: false, endpoints: ["ecr.api", "kms"] } };
const location = { file: "framework-config/networks/application.ts", line: 4, column: 3 };
const failed = (mode: ModeModel["mode"]) => ({ mode, ok: false, diagnostics: [
  { severity: "error" as const, stage: "load" as const, location, message: "(0, config_1.apiGatewayDeclaration) is not a function" },
  { severity: "error" as const, stage: "validate" as const, message: `${hidden} ${repository}` },
] });
const changes: BatchPlanResponse["changes"] = [
  { file: location.file, operation: "modify", diff: { unified: hidden, lines: [
    { kind: "context", text: `// ${hidden}` },
    { kind: "remove", oldLine: 4, text: '  interfaceEndpoints: ["ecr.api"],' },
    { kind: "add", newLine: 4, text: '  interfaceEndpoints: ["ecr.api", "kms"],' },
    { kind: "add", newLine: 5, text: `  password: '${hidden}', // ${hidden}` },
  ] } },
  { file: "cdk-app/.env.prod", diff: { unified: hidden, lines: [{ kind: "add", text: `HELLO=${hidden}`, newLine: 2 }] } },
];

test("failed review reports retain VPC intent, changed hunk coordinates and directly connected before/proposed state", t => {
  const root = mkdtempSync(path.join(realpathSync(tmpdir()), "studio-draft-report-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const plan = { planId: "7b36a105-3715-4c3b-825c-cf6d538ca579", changes, preflight: { dev: failed("dev"), prod: failed("prod") } };
  const capture = recordInspectorDraftError(root, {
    edits: [edit], snapshot, revision: "revision-one", plan,
    proposedModels: { dev: createModel("dev", ["ecr.api", "kms"]), prod: createModel("prod", ["ecr.api", "kms"]) },
  });
  assert.ok(capture);
  assert.equal(path.dirname(capture.file), path.join(root, ".cache/framework-studio/inspector-draft-errors"));
  const text = readFileSync(capture.file, "utf8");
  const report = JSON.parse(text);
  assert.deepEqual(report.edits[0].settings.endpoints, ["ecr.api", "kms"]);
  assert.deepEqual(report.scopedResources, ["island:vpc:application"]);
  assert.equal(report.preflight.dev.diagnostics[0].message, "apiGatewayDeclaration is not a function.");
  assert.deepEqual(report.preflight.dev.diagnostics[0].source, location);
  assert.deepEqual(report.before.dev.connections.map((connection: { from: string }) => connection.from), ["task:processor", "database:main", "private-zone:test-zone"]);
  assert.deepEqual(report.before.dev.resources[0].interfaceEndpoints, ["ecr.api"]);
  assert.deepEqual(report.proposed.prod.resources[0].interfaceEndpoints, ["ecr.api", "kms"]);
  assert.equal(report.diff[0].lines[1].newLine, 4);
  assert.equal(report.diff[0].lines[1].text, '  interfaceEndpoints: ["ecr.api", "kms"],');
  for (const excluded of [hidden, repository, "task:unrelated", "TEST_CUSTOM", ".env.prod", "password"]) assert.ok(!text.includes(excluded), `${excluded} should be absent`);
});

test("planning exceptions accumulate separately and a linked cache parent cannot receive reports", t => {
  const root = mkdtempSync(path.join(realpathSync(tmpdir()), "studio-draft-history-"));
  const linked = mkdtempSync(path.join(realpathSync(tmpdir()), "studio-draft-link-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  t.after(() => rmSync(linked, { recursive: true, force: true }));
  const input = { edits: [edit], revision: hidden, error: new Error(`Could not resolve ${hidden}`) };
  const first = recordInspectorDraftError(root, input);
  const second = recordInspectorDraftError(root, input);
  assert.ok(first && second);
  assert.notEqual(first.file, second.file);
  assert.equal(readdirSync(path.dirname(first.file)).length, 2);
  const contents = readFileSync(first.file, "utf8");
  assert.ok(!contents.includes(hidden));
  assert.equal(JSON.parse(contents).phase, "planning");
  symlinkSync(path.join(root, ".cache"), path.join(linked, ".cache"), process.platform === "win32" ? "junction" : "dir");
  assert.equal(recordInspectorDraftError(linked, input), undefined);
  assert.equal(readdirSync(path.dirname(first.file)).length, 2);
  assert.ok(existsSync(first.file) && existsSync(second.file));
});
