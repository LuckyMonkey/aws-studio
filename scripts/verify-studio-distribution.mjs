import assert from "node:assert/strict";
import { appendFileSync, existsSync, mkdirSync, realpathSync, writeFileSync } from "node:fs";
import path from "node:path";
import { distributionJson as json, distributionQualification, qualificationCache, readDistributionArchive, withInstalledStudio } from "./distribution-qualification.mjs";
import { hash, protectedTree } from "./qualification-evidence.mjs";
import { qualifyHistoricalApps } from "./qualify-supported-starters.mjs";
import { platformRoot } from "./test-project-source.mjs";

const [archiveInput, studioInput, projectInput, evidenceInput, ...extra] = process.argv.slice(2);
if (!evidenceInput || extra.length || !process.env.npm_config_cache) {
  throw new Error("Set npm_config_cache to a populated writable cache and pass <Studio archive> <Studio Node executable> <project Node executable> <new evidence directory>.");
}
const archive = readDistributionArchive(archiveInput);
const studioNode = realpathSync(studioInput), projectNode = realpathSync(projectInput);
const cache = qualificationCache(process.env.npm_config_cache);
assert.notEqual(studioNode, projectNode, "Choose independently installed Studio and project runtimes.");

mkdirSync(path.resolve(evidenceInput));
const evidence = realpathSync(evidenceInput);
const { install, record, run, toolchain } = distributionQualification(evidence, cache);
const { studio, release, bundledFramework, studioRuntime, studioEnv, launcher, starterPin } =
  install(archive, studioNode, projectNode, { readStarterPin: true });
assert.equal(release.version, json(platformRoot, "package.json").version);
const settings = json(platformRoot, "scripts/studio-release.json");
assert.equal(release.frameworkVersion, settings.frameworkVersion);
assert.equal(release.frameworkIntegrity, settings.frameworkIntegrity);
const selected = json(platformRoot, "scripts/starters.json");
assert.deepEqual(json(studio, "scripts/starters.json"), selected);

const project = path.join(evidence, "App é");
run("create and open an independent app offline", studioRuntime.node,
  [launcher, "--create-project", project, "--name", "qualification-app", "--print"], evidence, studioEnv);
const projectRuntime = toolchain("app", project, projectNode);
assert.notEqual(projectRuntime.npm, studioRuntime.npm);
const projectManifest = json(project, "package.json");
const projectFramework = path.join(project, "node_modules", "aws-studio");
assert.equal(realpathSync(projectFramework), projectFramework, "The app must install its own physical framework.");
const appRelease = json(projectFramework, "package.json").version;
const appPin = json(project, "package-lock.json").packages["node_modules/aws-studio"];
for (const key of ["version", "resolved", "integrity"]) {
  assert.equal(appPin[key], starterPin[key], `Create must preserve the embedded starter framework ${key}.`);
}
assert.equal(appPin.version, appRelease);
assert.equal(appPin.integrity, release.frameworkIntegrity, "Studio and the default starter must carry the qualified framework bytes.");
assert.equal(appPin.resolved, projectManifest.dependencies["aws-studio"]);
assert.deepEqual(json(project, "aws-studio.starter.json"), {
  version: 1, repository: selected.repository, commit: selected.commit, directory: selected.app,
  studioVersion: release.version, frameworkVersion: appRelease, frameworkIntegrity: appPin.integrity,
});
assert.deepEqual(json(project, "graphql-chain.review.json"), {
  version: 3, client: null, prisma: null, bindings: { api: null, client: null }, proofs: {},
}, "A new application must not inherit review decisions.");
record("independent runtime and artifact identities", {
  studio: release.version, studioRuntime, bundledFramework: release.frameworkVersion, frameworkSha256: hash(bundledFramework),
  appRelease, appRuntime: projectRuntime, appArchive: appPin.resolved, appArchiveIntegrity: appPin.integrity,
});

const git = (name, args) => run(name, "git", args, project);
assert.equal(realpathSync(git("locate the app's repository", ["rev-parse", "--show-toplevel"])), project);
appendFileSync(path.join(project, "framework.config.ts"),
  `\nif (process.versions.node !== ${JSON.stringify(projectRuntime.version)}) throw new Error("Wrong runtime for app evaluation");\n`);
// Interactive startup initializes missing deployment inputs from templates. Give
// this app its own local inputs so the full inventory proves that reopen preserves them.
for (const mode of ["dev", "prod"]) {
  const file = path.join(project, "cdk-app", `.env.${mode}`);
  if (!existsSync(file)) writeFileSync(file, "# Authored qualification input\n", { flag: "wx", mode: 0o600 });
}
git("stage the public smoke fixture", ["add", "--all"]);
git("save the independent repository revision", ["-c", "user.name=AWS Studio qualification",
  "-c", "user.email=qualification@example.invalid", "-c", "commit.gpgsign=false", "commit", "-m", "Record distribution smoke app"]);
const revision = git("record the app revision", ["rev-parse", "HEAD"]);
const before = protectedTree(project);
const snapshot = JSON.parse(run("reopen and evaluate the app", studioRuntime.node,
  [launcher, "--project", project, "--print"], evidence, studioEnv));
assert.equal(snapshot.repositoryRoot, project);
for (const mode of ["dev", "prod"]) assert.equal(snapshot.models[mode].status, "ok", JSON.stringify(snapshot.models[mode].diagnostics));
// --print evaluates declarations without mounting the packaged HTTP routes.
await withInstalledStudio({ executable: studioRuntime.node, launcher, project, cwd: evidence, env: studioEnv, record }, async api => {
  const history = await api("/agent-tasks");
  assert.equal(history.status, 200, "The installed GraphQL workspace must be able to read Coding history.");
  assert.deepEqual(history.value.tasks, [], "A new independent app starts with empty Coding history.");
  const chat = await api("/agent-lab/chat", {});
  assert.equal(chat.status, 400, "Conversation must validate the request before accessing a provider.");
  assert.equal((await api("/graphql/workspace")).status, 200);
  {
    assert.equal((await api("/identity/domain-dns/history")).status, 200);
    assert.equal((await api("/identity/domains")).status, 403);
    assert.equal((await api("/identity/domain-health")).status, 403);
  }
});
record("installed interactive Agent, GraphQL and domain boundaries passed", { revision });
const after = protectedTree(project);
assert.deepEqual(after, before);
assert.equal(git("verify source remains clean", ["status", "--porcelain", "--untracked-files=all"]), "");
assert.equal(git("verify the app revision", ["rev-parse", "HEAD"]), revision);
qualifyHistoricalApps({ evidence, projectNode, studioRuntime, launcher, studioEnv, toolchain, run, record });
record("installed distribution smoke passed", { revision, starter: selected.commit, before, after, permittedState: ".cache/framework-studio", modes: ["dev", "prod"] });
