import { testProjectRoot } from "./support/test-project";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { parseEnv } from "node:util";
import { defineInputs, input, listResourceDeclarations } from "aws-studio/config";
import { resolveDeploymentInputs, UNTARGETED_DEPLOYMENT } from "aws-studio/cdk/deployment";
import { projectDeclarations } from "aws-studio/config/project-declarations";
import { readCdkContext, resolveRepositoryTarget } from "aws-studio/deploy/node";

const { deploymentInputs } = projectDeclarations(testProjectRoot).deploymentInputs();

const platform = { CDK_DEFAULT_ACCOUNT: "111122223333", CDK_DEFAULT_REGION: "us-east-1" };
const resolve = (file: Record<string, string> = {}, context: Record<string, unknown> = {}) =>
  resolveDeploymentInputs({ getContext: (key) => context[key], env: { ...platform, ...file } });

test("deployment settings resolve like workload inputs: -c, then the inputs file, then the declared default", () => {
  // The name is the target's, from cdk-app/cdk.json; no inputs file or setting supplies one.
  assert.equal(resolve().deploymentName, UNTARGETED_DEPLOYMENT);
  assert.equal(resolve({ CDK_APP_NAME: "from-file" }, { cdkAppName: "from-context" }).deploymentName, UNTARGETED_DEPLOYMENT);
  assert.equal(resolveDeploymentInputs({ getContext: () => undefined, env: platform, target: { name: "acme-dev", mode: "dev" } }).deploymentName, "acme-dev");
  assert.equal(resolve({ SKIP_EMAIL_VERIFICATION: "TRUE" }).requestedSkipEmailVerification, true, "choices match without regard to case");
  assert.throws(() => resolve({ USE_FRONTEND_CUSTOM_DOMAIN: "maybe" }), /USE_FRONTEND_CUSTOM_DOMAIN \(or -c useFrontendCustomDomain\) must be "true" or "false"\. Received: maybe/);
  assert.deepEqual(resolve({ GOOGLE_CLIENT_ID: "  client  ", GOOGLE_CLIENT_SECRET: "fixture" }).signInProviders, { google: { clientId: "client" } });
});

test("RDS validation uses the selected production target's inputs and redacts an invalid winning value", () => {
  const root = mkdtempSync(path.join(tmpdir(), "rds-deployment-settings-"));
  try {
    mkdirSync(path.join(root, "cdk-app"));
    writeFileSync(path.join(root, "cdk-app/cdk.json"), JSON.stringify({ context: {
      "framework:app": "fixture",
      "framework:appId": "482d7a8f-d75c-4476-8a4e-5f6b83ea8b4f",
      "framework:targets": { release: { mode: "prod", account: platform.CDK_DEFAULT_ACCOUNT, inputs: "cdk-app/.env.release" } },
    } }));
    const file = path.join(root, "cdk-app/.env.release");
    writeFileSync(path.join(root, "cdk-app/.env.prod"), "DATABASE_INSTANCE_CLASS=conventional-file-is-not-selected\n");
    writeFileSync(file, "APP_DB_CLASS=db.t4g.micro\n");
    const context = { ...readCdkContext(root), deployment: "fixture-release", prodDeployment: true } as Record<string, unknown>;
    const getContext = (key: string) => context[key];
    const { target, inputsFile } = resolveRepositoryTarget({ root, get: getContext, env: {} });
    assert.equal(inputsFile, file);
    const inputs = defineInputs({ databaseClass: input.fromEnv("APP_DB_CLASS") }, { mode: "prod" });
    const resolveTarget = () => resolveDeploymentInputs({
      getContext, target, env: { ...platform, ...parseEnv(readFileSync(inputsFile, "utf8")) },
      databaseSettings: { instanceClass: "db.t3.micro" },
      databaseSettingInputs: { instanceClass: inputs.databaseClass },
    });
    assert.equal(resolveTarget().database.instanceClass, "db.t4g.micro");
    writeFileSync(file, "APP_DB_CLASS=\n");
    assert.equal(resolveTarget().database.instanceClass, "db.t3.micro");
    writeFileSync(file, "APP_DB_CLASS=db.t4g.micro\nDATABASE_INSTANCE_CLASS=invalid-private-fixture\n");
    assert.throws(resolveTarget, error => {
      assert.ok(error instanceof Error);
      assert.match(error.message, /settings\.instanceClass from DATABASE_INSTANCE_CLASS/);
      assert.doesNotMatch(error.message, /invalid-private-fixture|conventional-file-is-not-selected/);
      return true;
    });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("older and differently cased context keys are still honored", () => {
  const prod = { prodDeployment: "true" };
  const certificate = "arn:aws:acm:us-east-1:111122223333:certificate/abcd";
  const frontend = resolve({ FRONTEND_URL: "https://app.example.com" }, { ...prod, frontendCloudFrontCertificateArn: certificate });
  assert.equal(frontend.configuredFrontendCloudFrontCertificateArn, certificate);
  const legacy = resolve({}, { retainStatefulResouces: "true" });
  assert.equal(legacy.retainStatefulResources, true);
  assert.ok(legacy.warnings.some((warning) => /retainStatefulResouces is misspelled/.test(warning)));
  assert.equal(resolve({ RETAIN_STATEFUL_RESOURCES: "true" }, { retainStatefulResources: "false" }).retainStatefulResources, false, "the current spelling wins");
});

test("every deployment setting is a documented declaration the same in both graphs", () => {
  const dev = listResourceDeclarations(deploymentInputs("dev"));
  const prod = listResourceDeclarations(deploymentInputs("prod"));
  assert.deepEqual(dev, prod, "development settings are refused in production out loud, so production still reads them");
  for (const reference of dev) {
    assert.ok(reference.note, `${reference.fromEnv} explains itself where Studio shows it`);
    assert.equal(reference.kind, "string");
  }
});
