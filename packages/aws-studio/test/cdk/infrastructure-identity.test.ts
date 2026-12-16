import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import os, { devNull } from "node:os";
import path from "node:path";
import test from "node:test";
import { assemblyDirectory, compareAssemblyIdentity, compareStatefulAssemblyIdentity, offlineSynthesisEnvironment, readAssemblyIdentity } from "../../cli/infrastructure-identity";
import { resolveRepositoryTarget } from "../../src/deploy/node";

const ASSET = "a".repeat(64);
const OTHER_ASSET = "b".repeat(64);

interface FixtureStack {
  readonly name: string;
  readonly resources: Record<string, { Type: string; Properties?: unknown }>;
  readonly outputs?: Record<string, { Value: unknown; Export?: { Name: unknown } }>;
  readonly dependsOn?: readonly string[];
  readonly assets?: readonly string[];
  readonly tags?: Record<string, string>;
}

/** A minimal cloud assembly: manifest.json, one template and one asset manifest per stack. */
function assembly(stacks: readonly FixtureStack[]): string {
  const directory = mkdtempSync(path.join(os.tmpdir(), "identity-assembly-"));
  const artifacts: Record<string, unknown> = {};
  for (const stack of stacks) {
    const templateFile = `${stack.name}.template.json`;
    writeFileSync(path.join(directory, templateFile), JSON.stringify({ Resources: stack.resources, ...(stack.outputs ? { Outputs: stack.outputs } : {}) }));
    const files: Record<string, unknown> = { ["f".repeat(64)]: { source: { path: templateFile, packaging: "file" } } };
    for (const asset of stack.assets ?? []) files[asset] = { source: { path: `asset.${asset}`, packaging: "zip" } };
    writeFileSync(path.join(directory, `${stack.name}.assets.json`), JSON.stringify({ version: "48.0.0", files, dockerImages: {} }));
    artifacts[`${stack.name}.assets`] = { type: "cdk:asset-manifest", properties: { file: `${stack.name}.assets.json` } };
    artifacts[stack.name] = {
      type: "aws:cloudformation:stack",
      environment: "aws://111111111111/us-east-1",
      properties: { templateFile, tags: stack.tags ?? { "framework:owner": "matts-aws-framework" } },
      dependencies: [`${stack.name}.assets`, ...(stack.dependsOn ?? [])],
    };
  }
  writeFileSync(path.join(directory, "manifest.json"), JSON.stringify({ version: "48.0.0", artifacts }));
  return directory;
}

const base: FixtureStack[] = [
  { name: "app-dev-Foundation", resources: { Bucket83908E77: { Type: "AWS::S3::Bucket", Properties: { BucketEncryption: "AES256" } } }, outputs: { BucketName: { Value: "x", Export: { Name: "app-dev-Foundation:BucketName" } } } },
  {
    name: "app-dev-Workloads",
    dependsOn: ["app-dev-Foundation"],
    assets: [ASSET],
    resources: {
      SignInFunction1A2B3C4D: { Type: "AWS::Lambda::Function", Properties: { Code: { S3Bucket: "cdk-assets", S3Key: `${ASSET}.zip` }, MemorySize: 512 } },
      SignInRole5E6F7A8B: { Type: "AWS::IAM::Role" },
    },
  },
];

function withAssembly<T>(stacks: readonly FixtureStack[], use: (directory: string) => T): T {
  const directory = assembly(stacks);
  try { return use(directory); } finally { rmSync(directory, { recursive: true, force: true }); }
}

test("reads each stack's resources, outputs, dependencies, tags and referenced assets", () => {
  const identity = withAssembly(base, readAssemblyIdentity);
  const workloads = identity.stacks["app-dev-Workloads"]!;
  assert.deepEqual(workloads.resources, { SignInFunction1A2B3C4D: "AWS::Lambda::Function", SignInRole5E6F7A8B: "AWS::IAM::Role" });
  assert.deepEqual(workloads.dependencies, ["app-dev-Foundation"], "asset manifests are not stack dependencies");
  assert.deepEqual(workloads.assets, { SignInFunction1A2B3C4D: [ASSET] }, "the template's own file asset is not a resource asset");
  assert.deepEqual(identity.stacks["app-dev-Foundation"]!.outputs, { BucketName: "app-dev-Foundation:BucketName" });
  assert.deepEqual(identity.stacks["app-dev-Foundation"]!.tags, { "framework:owner": "matts-aws-framework" });
  assert.equal(identity.stacks["app-dev-Foundation"]!.environment, "aws://111111111111/us-east-1");
});

test("an unchanged assembly compares identical in identity, properties and assets", () => {
  const before = withAssembly(base, readAssemblyIdentity), after = withAssembly(base, readAssemblyIdentity);
  assert.deepEqual(compareAssemblyIdentity(before, after), { identical: true, identity: [], properties: [], assets: [] });
});

test("identity differences name the stack and logical id: removal, type change, export rename and dependency change", () => {
  const before = withAssembly(base, readAssemblyIdentity);
  const changed: FixtureStack[] = [
    { ...base[0]!, resources: { Bucket83908E77: { Type: "AWS::S3::BucketPolicy" } }, outputs: { BucketName: { Value: "x", Export: { Name: "renamed:BucketName" } } } },
    { ...base[1]!, dependsOn: [], resources: { SignInFunction1A2B3C4D: base[1]!.resources.SignInFunction1A2B3C4D! } },
  ];
  const result = compareAssemblyIdentity(before, withAssembly(changed, readAssemblyIdentity));
  assert.equal(result.identical, false);
  assert.deepEqual(result.identity, [
    "app-dev-Foundation: Bucket83908E77 changed type AWS::S3::Bucket → AWS::S3::BucketPolicy",
    "app-dev-Foundation: output BucketName export app-dev-Foundation:BucketName → renamed:BucketName",
    "app-dev-Workloads: dependencies app-dev-Foundation → (none)",
    "app-dev-Workloads: SignInRole5E6F7A8B (AWS::IAM::Role) removed",
  ]);
});

test("stacks added or removed are identity differences", () => {
  const before = withAssembly(base, readAssemblyIdentity), after = withAssembly([base[0]!], readAssemblyIdentity);
  assert.deepEqual(compareAssemblyIdentity(before, after).identity, ["app-dev-Workloads: stack removed"]);
  assert.deepEqual(compareAssemblyIdentity(after, before).identity, ["app-dev-Workloads: stack added"]);
});

test("a rebuilt asset is an asset change only, and a configuration change is a property change only", () => {
  const before = withAssembly(base, readAssemblyIdentity);
  const rebuilt = withAssembly([base[0]!, { ...base[1]!, assets: [OTHER_ASSET], resources: { ...base[1]!.resources, SignInFunction1A2B3C4D: { Type: "AWS::Lambda::Function", Properties: { Code: { S3Bucket: "cdk-assets", S3Key: `${OTHER_ASSET}.zip` }, MemorySize: 512 } } } }], readAssemblyIdentity);
  assert.deepEqual(compareAssemblyIdentity(before, rebuilt), { identical: true, identity: [], properties: [], assets: ["app-dev-Workloads: SignInFunction1A2B3C4D asset aaaaaaaaaaaa → bbbbbbbbbbbb"] });
  const resized = withAssembly([base[0]!, { ...base[1]!, resources: { ...base[1]!.resources, SignInFunction1A2B3C4D: { Type: "AWS::Lambda::Function", Properties: { Code: { S3Bucket: "cdk-assets", S3Key: `${ASSET}.zip` }, MemorySize: 1024 } } } }], readAssemblyIdentity);
  assert.deepEqual(compareAssemblyIdentity(before, resized), { identical: true, identity: [], properties: ["app-dev-Workloads: SignInFunction1A2B3C4D (AWS::Lambda::Function) properties changed"], assets: [] });
});

test("an assembly directory without a manifest is refused", () => {
  const directory = mkdtempSync(path.join(os.tmpdir(), "identity-empty-"));
  try {
    mkdirSync(path.join(directory, "nested"));
    assert.throws(() => readAssemblyIdentity(directory), /manifest\.json/);
  } finally { rmSync(directory, { recursive: true, force: true }); }
});

test("captures synthesize into one fixed directory per mode, at the depth of cdk-app/cdk.out", () => {
  // Sourcemaps record source paths relative to the output directory, so bundle hashes are
  // comparable only between captures written at the same place, and match `cdk synth` only at
  // cdk.out's depth. The directory is ignored by Git and by every Docker build context.
  const root = path.resolve("/application");
  assert.equal(assemblyDirectory(root, "prod"), path.join(root, ".cache", "infrastructure-assembly-prod"));
  assert.equal(assemblyDirectory(root, "dev"), assemblyDirectory(root, "dev"));
  assert.equal(path.relative(root, assemblyDirectory(root, "dev")).split(path.sep).length, path.relative(root, path.join(root, "cdk-app", "cdk.out")).split(path.sep).length);
});

test("named captures use the authored target inputs and remove all conventional credential providers", () => {
  const root = mkdtempSync(path.join(os.tmpdir(), "named-identity-"));
  try {
    const cdk = path.join(root, "cdk-app");
    mkdirSync(cdk);
    writeFileSync(path.join(cdk, "cdk.json"), JSON.stringify({ context: {
      "framework:app": "fixture", "framework:appId": "ad3d5e8d-8068-43e3-b060-09896f2bf139",
      "framework:targets": { prod: { account: "111111111111", region: "eu-west-2", inputs: "cdk-app/.env.named" } },
      deployment: "unexpected", useLocalDevStack: true,
    } }));
    writeFileSync(path.join(cdk, "cdk.context.json"), JSON.stringify({ "fixture:lookup": 7, prodDeployment: false, "framework:targets": {} }));
    writeFileSync(path.join(cdk, ".env.named"), "FIXTURE_VALUE=yes\n");
    const env = offlineSynthesisEnvironment({ repositoryRoot: root, mode: "prod", deployment: "fixture-prod", bundling: false, outdir: cdk, account: "111111111111", region: "eu-west-2" }, {
      AWS_PROFILE: "fixture", AWS_ACCESS_KEY_ID: "fixture", AWS_WEB_IDENTITY_TOKEN_FILE: "fixture",
      AWS_CONTAINER_CREDENTIALS_FULL_URI: "fixture", AWS_CONTAINER_AUTHORIZATION_TOKEN_FILE: "fixture",
      Aws_config_file: "fixture", AWS_SHARED_CREDENTIALS_FILE: "fixture", AWS_EC2_METADATA_DISABLED: "false",
      NODE_OPTIONS: "--require=fixture", FRAMEWORK_INPUTS_FILE: "unexpected", PATH: "fixture-tools",
    });
    const context = JSON.parse(env.CDK_CONTEXT_JSON!);
    const resolved = resolveRepositoryTarget({ root, get: key => context[key], env });
    assert.equal(resolved.target.name, "fixture-prod");
    assert.equal(resolved.inputsFile, path.join(cdk, ".env.named"));
    assert.equal(context["fixture:lookup"], 7);
    assert.deepEqual(context["aws:cdk:bundling-stacks"], []);
    assert.equal(env.AWS_CONFIG_FILE, devNull);
    assert.equal(env.AWS_SHARED_CREDENTIALS_FILE, devNull);
    assert.equal(env.AWS_EC2_METADATA_DISABLED, "true");
    assert.equal(env.PATH, "fixture-tools");
    for (const key of ["AWS_PROFILE", "AWS_ACCESS_KEY_ID", "AWS_WEB_IDENTITY_TOKEN_FILE", "AWS_CONTAINER_CREDENTIALS_FULL_URI", "AWS_CONTAINER_AUTHORIZATION_TOKEN_FILE", "Aws_config_file", "FRAMEWORK_INPUTS_FILE", "NODE_OPTIONS"]) assert.equal(env[key], undefined);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test("redacted stateful comparison counts physical risk across stateful stacks and dependencies", () => {
  const network: FixtureStack = { name: "PrivateNetwork", resources: { Route: { Type: "AWS::EC2::Route", Properties: { Cidr: "before-private-route" } } } };
  const rds: FixtureStack = { name: "PrivateDatabase", dependsOn: [network.name], resources: { Writer: { Type: "AWS::RDS::DBInstance" } }, tags: { private: "before-private-tag" } };
  const stateless: FixtureStack = { ...base[1]!, dependsOn: [] };
  const before = withAssembly([network, rds, stateless], readAssemblyIdentity);
  const changed = withAssembly([
    { ...network, resources: { Route: { Type: "AWS::EC2::Route", Properties: { Cidr: "after-private-route" } } } },
    { ...rds, resources: { Writer: { Type: "AWS::RDS::DBInstance", Properties: { DeletionProtection: true } } }, tags: { private: "after-private-tag" } },
  ], readAssemblyIdentity);
  assert.deepEqual(compareStatefulAssemblyIdentity(before, changed), {
    status: "changed", targetSelection: "not-recorded", stacks: { before: 2, after: 2 }, changes: { identity: 1, properties: 2, assets: 0 },
  });
  const named = { digest: "c".repeat(64), bundling: false };
  assert.equal(compareStatefulAssemblyIdentity({ ...before, namedTarget: named }, { ...before, namedTarget: named }).targetSelection, "matched");
  assert.throws(() => compareStatefulAssemblyIdentity({ ...before, namedTarget: named }, { ...changed, namedTarget: { ...named, bundling: true } }), /same named deployment/);
  const empty = { version: 1, stacks: {} } as const;
  assert.equal(compareStatefulAssemblyIdentity(empty, empty).status, "no-stateful-stacks");
});

test("the CLI captures and compares a named target through the application's CDK entry point", () => {
  const root = mkdtempSync(path.join(os.tmpdir(), "named-identity-cli-"));
  try {
    const cdk = path.join(root, "cdk-app");
    mkdirSync(path.join(cdk, "bin"), { recursive: true });
    const cdkModules = path.dirname(path.dirname(require.resolve("aws-cdk-lib/package.json")));
    symlinkSync(cdkModules, path.join(cdk, "node_modules"), "junction");
    writeFileSync(path.join(cdk, "cdk.json"), JSON.stringify({ context: {
      "framework:app": "fixture", "framework:appId": "ad3d5e8d-8068-43e3-b060-09896f2bf139",
      "framework:targets": { prod: { account: "111111111111", region: "eu-west-2", inputs: "cdk-app/.env.named" } },
    } }));
    const resolver = path.resolve(__dirname, "../../src/deploy/node.ts");
    writeFileSync(path.join(cdk, "bin/app.ts"), `
      import assert from "node:assert/strict";
      import { readFileSync } from "node:fs";
      import { devNull } from "node:os";
      import { App, CfnResource, Stack } from "aws-cdk-lib";
      import { resolveRepositoryTarget } from ${JSON.stringify(resolver)};
      assert.equal(process.env.AWS_SHARED_CREDENTIALS_FILE, devNull);
      assert.equal(process.env.AWS_ACCESS_KEY_ID, undefined);
      const app = new App();
      const { target, inputsFile } = resolveRepositoryTarget({ root: ${JSON.stringify(root)}, get: key => app.node.tryGetContext(key), env: process.env });
      const stack = new Stack(app, target.name, { env: { account: target.account, region: target.region } });
      new CfnResource(stack, "Writer", { type: "AWS::RDS::DBInstance", properties: { DeletionProtection: readFileSync(inputsFile, "utf8").trim() === "protect" } });
      app.synth();
    `);
    const entry = path.resolve(__dirname, "../../cli/infrastructure-identity.ts");
    const run = (...args: string[]) => spawnSync(process.execPath, ["--import", "tsx", entry, ...args], { cwd: process.cwd(), encoding: "utf8", env: {
      ...process.env, FRAMEWORK_REPOSITORY_ROOT: root, FRAMEWORK_INPUTS_FILE: "unexpected", AWS_ACCESS_KEY_ID: "fixture-credential",
    } });
    const [before, after] = [path.join(root, "before.json"), path.join(root, "after.json")];
    const capture = (out: string, ...options: string[]) => run("capture", "--deployment", "fixture-prod", "--out", out, ...options);
    writeFileSync(path.join(cdk, ".env.named"), "snapshot\n");
    const initial = capture(before);
    assert.equal(initial.status, 0, initial.stderr);
    writeFileSync(path.join(cdk, ".env.named"), "protect\n");
    const candidate = capture(after);
    assert.equal(candidate.status, 0, candidate.stderr);
    const compare = run("compare", before, after, "--stateful");
    assert.equal(compare.status, 1, compare.stderr);
    assert.deepEqual(JSON.parse(compare.stdout), {
      status: "changed", targetSelection: "matched", stacks: { before: 1, after: 1 }, changes: { identity: 0, properties: 1, assets: 0 },
    });
    const wrong = capture(after, "--region", "us-east-1");
    assert.equal(wrong.status, 1);
    assert.match(wrong.stderr, /pinned account and region/);
  } finally { rmSync(root, { recursive: true, force: true }); }
});
