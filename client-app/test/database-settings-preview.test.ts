import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { defineDatabase, defineFrameworkConfig, defineInputs, defineNetwork, input } from "aws-studio/config";
import { testProjectRoot } from "../../scripts/test-project";
import { databaseSettingsPreview, databaseSettingsReviewIssue } from "../server/database-settings-preview";
import { withDeploymentInputs } from "../server/deployment-inputs";
import { projectModel } from "../server/model/project";

const network = defineNetwork({ id: "app", cidr: "10.0.0.0/16", zones: 2 });
const inputs = defineInputs({ sizing: input.fromEnv("APP_DB_CLASS") }, { mode: "prod" });
const defaults = { lambda: { runtime: "nodejs24", packaging: "zip", architecture: "arm64", memorySize: 128, timeoutSeconds: 10, bundling: {} } } as const;
const declarations = { defaults, inputs, networks: [network], http: [], webSocket: [], events: [], services: [] };
const declaration = defineDatabase({
  id: "application", vpc: network, settings: { instanceClass: "db.t3.micro" },
  settingsInputs: { instanceClass: inputs.sizing },
});

test("a configured direct override remains visible when a public alias claims its name and CDK context wins", () => {
  const root = mkdtempSync(path.join(tmpdir(), "studio-database-override-"));
  try {
    mkdirSync(path.join(root, "cdk-app"));
    writeFileSync(path.join(root, "cdk-app/.env.prod"), "DATABASE_INSTANCE_CLASS=unpublished-fixture-value\n");
    writeFileSync(path.join(root, "cdk-app/cdk.json"), JSON.stringify({ context: { databaseInstanceClass: "db.t4g.micro" } }));
    const catalog = defineInputs({ alias: input.fromEnv("DATABASE_INSTANCE_CLASS") }, { mode: "prod" });
    const database = defineDatabase({ id: declaration.id, vpc: network, settingsInputs: { instanceClass: catalog.alias } });
    const config = defineFrameworkConfig({ ...declarations, inputs: catalog, database });
    const projected = projectModel(config, { mode: "prod" });
    const prod = { ...projected, managedDatabase: { ...projected.managedDatabase!, ...databaseSettingsPreview(root, testProjectRoot, database) } };
    const graph = withDeploymentInputs(root, prod, { dev: projectModel(config, { mode: "dev" }), prod });
    const [edge, ...others] = graph.edges.filter(member => member.relation === "databaseSetting");
    assert.equal(others.length, 0);
    assert.equal(edge?.from, "resource:alias");
    assert.match(edge?.detail ?? "", /DATABASE_INSTANCE_CLASS is configured in cdk-app\/\.env\.prod.*CDK context databaseInstanceClass takes precedence/);
    assert.doesNotMatch(JSON.stringify(edge), /unpublished-fixture-value/);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test("conventional production preview uses the installed resolver and publishes only source evidence", () => {
  const root = mkdtempSync(path.join(tmpdir(), "studio-database-preview-"));
  try {
    mkdirSync(path.join(root, "cdk-app"));
    // A named target uses a different file in CDK, which is not consulted by a mode preview.
    const contextFile = path.join(root, "cdk-app/cdk.json");
    const context = { "framework:targets": { release: { inputs: "cdk-app/.env.release" } } };
    writeFileSync(contextFile, JSON.stringify({ context }));
    writeFileSync(path.join(root, "cdk-app/.env.release"), "APP_DB_CLASS=db.t4g.micro\n");
    const conventional = path.join(root, "cdk-app/.env.prod");
    const preview = () => databaseSettingsPreview(root, testProjectRoot, declaration);
    const fallback = preview();
    assert.deepEqual(fallback?.settingSources?.instanceClass, { kind: "literal", input: "resource:sizing" });
    assert.equal(fallback?.settingsPreview?.inputFile, "cdk-app/.env.prod");
    writeFileSync(conventional, "APP_DB_CLASS=unpublished-fixture-value\nOTHER_KEY=unrelated-fixture-value\n");
    const invalid = preview();
    assert.deepEqual(invalid?.settingsPreview?.issue?.settings, ["instanceClass"]);
    assert.match(invalid?.settingsPreview?.issue?.message ?? "", /settings\.instanceClass.*inputs\.sizing.*APP_DB_CLASS/);
    assert.doesNotMatch(JSON.stringify(invalid), /unpublished-fixture-value|unrelated-fixture-value/);

    const graph = projectModel(defineFrameworkConfig({ ...declarations, database: declaration }), { mode: "prod" });
    const baseline = { ...graph, managedDatabase: { ...graph.managedDatabase!, ...fallback } };
    const draft = { ...graph, managedDatabase: { ...graph.managedDatabase!, ...invalid } };
    assert.match(databaseSettingsReviewIssue(draft, baseline) ?? "", /Conventional production preview uses cdk-app\/\.env\.prod/);
    assert.equal(databaseSettingsReviewIssue(draft, draft), undefined, "unrelated edits remain reviewable");

    writeFileSync(contextFile, JSON.stringify({ context: { ...context, databaseInstanceClass: "db.t4g.micro" } }));
    const shadowed = preview();
    assert.deepEqual(shadowed?.settingSources?.instanceClass, { kind: "context", contextKey: "databaseInstanceClass" });
    assert.equal(shadowed?.settingsPreview?.issue, undefined);
  } finally { rmSync(root, { recursive: true, force: true }); }
});
