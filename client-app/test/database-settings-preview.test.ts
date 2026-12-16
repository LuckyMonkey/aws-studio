import assert from "./support/assert";
import { existsSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { defineDatabase, defineFrameworkConfig, defineInputs, defineNetwork, input } from "aws-studio/config";
import { databaseInputReviewIssue, databaseSettingsPreview, databaseSettingsReviewIssue } from "../server/database-settings-preview";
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
    const prod = { ...projected, managedDatabase: { ...projected.managedDatabase!, ...databaseSettingsPreview(root, database) } };
    const graph = withDeploymentInputs(root, prod, { dev: projectModel(config, { mode: "dev" }), prod });
    const [edge, ...others] = graph.edges.filter(member => member.relation === "databaseSetting");
    assert.equal(others.length, 0);
    assert.equal(edge?.from, "resource:alias");
    assert.match(edge?.detail ?? "", /DATABASE_INSTANCE_CLASS is configured in cdk-app\/\.env\.prod.*CDK context databaseInstanceClass takes precedence/);
    assert.doesNotMatch(JSON.stringify(edge), /unpublished-fixture-value/);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test("conventional production preview uses the Studio resolver and publishes only source evidence", () => {
  const root = mkdtempSync(path.join(tmpdir(), "studio-database-preview-"));
  try {
    mkdirSync(path.join(root, "cdk-app"));
    // A named target uses a different file in CDK, which is not consulted by a mode preview.
    const contextFile = path.join(root, "cdk-app/cdk.json");
    const context = { "framework:targets": { release: { inputs: "cdk-app/.env.release" } } };
    writeFileSync(contextFile, JSON.stringify({ context }));
    writeFileSync(path.join(root, "cdk-app/.env.release"), "APP_DB_CLASS=db.t4g.micro\n");
    const conventional = path.join(root, "cdk-app/.env.prod");
    const preview = () => databaseSettingsPreview(root, declaration);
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

test("named production targets resolve their own repository files without publishing private values", () => {
  const root = mkdtempSync(path.join(tmpdir(), "studio-database-targets-"));
  try {
    mkdirSync(path.join(root, "cdk-app"));
    mkdirSync(path.join(root, "inputs"));
    const contextFile = path.join(root, "cdk-app/cdk.json");
    const target = (inputs: string) => ({ mode: "prod", account: "111122223333", inputs });
    writeFileSync(contextFile, JSON.stringify({ context: {
      "framework:app": "fixture",
      "framework:appId": "482d7a8f-d75c-4476-8a4e-5f6b83ea8b4f",
      "framework:targets": { release: target("inputs/release.env"), staging: target("inputs/staging.env"), missing: target("inputs/missing.env"), outside: target("../not-in-project.env") },
    } }));
    writeFileSync(path.join(root, "inputs/release.env"), "APP_DB_CLASS=db.t4g.micro\n");
    writeFileSync(path.join(root, "inputs/staging.env"), "");
    const first = databaseSettingsPreview(root, declaration);
    const targets = new Map(first?.settingsTargets?.map(target => [target.name, target]));
    assert.deepEqual(targets.get("fixture-release")?.sources?.instanceClass, { kind: "mapping", input: "resource:sizing", variable: "APP_DB_CLASS" });
    assert.equal(targets.get("fixture-release")?.inputFile, "inputs/release.env");
    assert.equal(targets.get("fixture-release")?.values?.instanceClass, undefined);
    assert.equal(targets.get("fixture-staging")?.values?.instanceClass, "db.t3.micro");
    assert.doesNotMatch(JSON.stringify(first), /db\.t4g\.micro|not-in-project\.env/);
    assert.match(targets.get("fixture-missing")?.issue?.message ?? "", /fixture-missing/);
    assert.match(targets.get("fixture-outside")?.issue?.message ?? "", /fixture-outside/);

    writeFileSync(path.join(root, "inputs/release.env"), "APP_DB_CLASS=private-invalid-value\n");
    const second = databaseSettingsPreview(root, declaration);
    const graph = projectModel(defineFrameworkConfig({ ...declarations, database: declaration }), { mode: "prod" });
    const baseline = { ...graph, managedDatabase: { ...graph.managedDatabase!, ...first } };
    const draft = { ...graph, managedDatabase: { ...graph.managedDatabase!, ...second } };
    assert.match(databaseSettingsReviewIssue(draft, baseline) ?? "", /Production target fixture-release uses inputs\/release\.env/);
    assert.doesNotMatch(JSON.stringify(second), /private-invalid-value/);

    if (process.platform !== "win32") {
      rmSync(path.join(root, "inputs/release.env"));
      symlinkSync(path.join(root, "inputs/staging.env"), path.join(root, "inputs/release.env"), "file");
      const linked = databaseSettingsPreview(root, declaration)?.settingsTargets?.find(target => target.name === "fixture-release");
      assert.match(linked?.issue?.message ?? "", /fixture-release/);
    }
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test("background and draft database previews use Studio's resolver across project roots", () => {
  const scratch = mkdtempSync(path.join(tmpdir(), "studio-host-database-preview-"));
  try {
    for (const id of ["alpha", "beta"]) {
      const root = path.join(scratch, id);
      const release = path.join(root, "node_modules/aws-studio");
      const witness = path.join(root, "resolver-loaded");
      const privateValue = `fixture-private-db-${id}`;
      const draftValue = `fixture-draft-db-${id}`;
      const before = `DATABASE_INSTANCE_CLASS=${privateValue}\n`;
      const after = `DATABASE_INSTANCE_CLASS=${draftValue}\n`;
      mkdirSync(release, { recursive: true });
      mkdirSync(path.join(root, "cdk-app"));
      writeFileSync(path.join(root, "package.json"), JSON.stringify({ dependencies: { "aws-studio": "1.0.2" } }));
      writeFileSync(path.join(release, "package.json"), JSON.stringify({
        name: "aws-studio", version: "1.0.2", exports: { "./config/database": "./database.cjs" },
      }));
      writeFileSync(path.join(release, "database.cjs"), `
        require("node:fs").writeFileSync(${JSON.stringify(witness)}, "loaded");
        exports.inspectDatabaseSettings = () => ({ sources: {}, values: {} });
      `);
      writeFileSync(path.join(root, "cdk-app/cdk.json"), "{}");
      writeFileSync(path.join(root, "cdk-app/.env.prod"), before);

      const preview = (text?: string) => databaseSettingsPreview(root, declaration, text);
      const background = preview();
      const draft = databaseInputReviewIssue(preview, before, after);
      assert.match(background.settingsPreview?.issue?.message ?? "", /settings\.instanceClass from DATABASE_INSTANCE_CLASS/);
      assert.match(draft ?? "", /settings\.instanceClass from DATABASE_INSTANCE_CLASS.*cdk-app\/\.env\.prod/);
      const visible = JSON.stringify({ background, draft });
      assert.ok(!visible.includes(privateValue) && !visible.includes(draftValue));
      assert.equal(existsSync(witness), false, `${id}'s installed resolver must never load in the host`);
    }
  } finally { rmSync(scratch, { recursive: true, force: true }); }
});
