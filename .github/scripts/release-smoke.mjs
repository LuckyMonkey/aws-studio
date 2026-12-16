import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { findProjectToolchain, projectToolchainEnv } from "../../packages/aws-studio/cli/project-node.mjs";
import { platformRoot, readStarterFiles, readStarterSelection, writeStarterFiles } from "../../scripts/test-project-source.mjs";
import { historicalStarters } from "../../scripts/qualify-supported-starters.mjs";
import { readDistributionArchive } from "../../scripts/distribution-qualification.mjs";

const [mode, ...extra] = process.argv.slice(2);
assert.ok(["acquire", "acquire-current", "pack", "verify", "probe"].includes(mode) && !extra.length, "Choose acquire, acquire-current, pack, verify or probe.");
const release = JSON.parse(readFileSync(path.join(platformRoot, "scripts/studio-release.json"), "utf8"));
const { version: studioVersion } = JSON.parse(readFileSync(path.join(platformRoot, "package.json"), "utf8"));
for (const version of [studioVersion, release.frameworkVersion, release.runtime.node, release.runtime.npm]) {
  assert.match(version, /^\d+\.\d+\.\d+$/);
}
const temp = realpathSync(process.env.RUNNER_TEMP ?? tmpdir());
const scratch = mkdtempSync(path.join(temp, "studio-ci-"));
const npm = (toolchain, args, cwd = platformRoot, env = process.env, capture = false) =>
  execFileSync(toolchain.node, [toolchain.npm, ...args], {
    cwd, env: projectToolchainEnv(toolchain, env), encoding: "utf8", windowsHide: true,
    stdio: capture ? ["ignore", "pipe", "inherit"] : "inherit",
  });
const select = (root, node) => findProjectToolchain(root, { ...process.env, AWS_STUDIO_NODE: node });

// Probe from the same restricted Windows process as the installer. The
// ordinary resolver intentionally suppresses errors while searching PATH.
function probeRuntime(executable, root) {
  const node = realpathSync(executable);
  const npmCli = realpathSync(path.join(path.dirname(node), "node_modules/npm/bin/npm-cli.js"));
  const expected = readFileSync(path.join(root, ".nvmrc"), "utf8").trim();
  const manager = JSON.parse(readFileSync(path.join(root, "package.json"), "utf8")).packageManager;
  for (const [args, version] of [[["--version"], "v" + expected], [[npmCli, "--version"], manager.slice(4)]]) {
    console.log("Checking", node, ...args);
    const actual = execFileSync(node, args, { encoding: "utf8", windowsHide: true, timeout: 10_000 }).trim();
    assert.equal(actual, version);
  }
  const selected = select(root, node);
  assert.equal(selected.node, node);
  assert.equal(selected.npm, npmCli);
}

async function main() {
  if (mode === "acquire" || mode === "acquire-current") {
    const project = select(platformRoot, process.execPath);
    // Acquire the exact app's locked registry content before the offline proof.
    // This step never executes lifecycle scripts from the starter or packages.
    const acquired = new Set();
    const selections = [readStarterSelection()];
    if (mode === "acquire") selections.push(...historicalStarters());
    for (const selection of selections) {
      const starter = path.join(scratch, selection.commit, selection.app);
      if (existsSync(starter)) continue;
      writeStarterFiles(starter, readStarterFiles(selection));
      const appRuntime = select(starter, process.execPath);
      // Only deduplicate the registry cache fill. Both offline installs and
      // both historical/current provenance checks still run independently.
      const key = [appRuntime.node, appRuntime.npm,
        createHash("sha256").update(readFileSync(path.join(starter, "package-lock.json"))).digest("hex")].join("\n");
      if (acquired.has(key)) continue;
      npm(appRuntime, ["ci", "--ignore-scripts", "--prefer-offline", "--no-audit", "--no-fund"], starter);
      acquired.add(key);
      console.log(`Acquired ${selection.app} at ${selection.commit} on ${process.platform}/${process.arch}.`);
    }
    const cache = realpathSync(npm(project, ["config", "get", "cache"], platformRoot, process.env, true).trim());
    if (process.env.GITHUB_OUTPUT) {
      assert.ok(!/[\r\n]/.test(project.node + cache), "CI paths must fit on one line.");
      appendFileSync(process.env.GITHUB_OUTPUT,
        `project_node=${project.node}\nnpm_cache=${cache}\nstudio_node_version=${release.runtime.node}\n`);
    }
  } else {
    const projectNode = process.env.AWS_STUDIO_CI_PROJECT_NODE;
    const cache = process.env.npm_config_cache;
    assert.ok(projectNode && path.isAbsolute(projectNode) && (mode === "probe" || cache && path.isAbsolute(cache)),
      "Use the project Node executable and cache from the acquire step.");
    const pins = path.join(scratch, "studio-runtime");
    mkdirSync(pins);
    writeFileSync(path.join(pins, ".nvmrc"), release.runtime.node + "\n");
    writeFileSync(path.join(pins, "package.json"), JSON.stringify({ packageManager: `npm@${release.runtime.npm}` }));
    if (mode === "probe") {
      assert.equal(process.platform, "win32");
      probeRuntime(process.execPath, pins);
      probeRuntime(projectNode, platformRoot);
      const { assertWindowsUserContext } = await import("../../packages/aws-studio/cli/windows-security.ts");
      assertWindowsUserContext();
      console.log("Both pinned toolchains and the Windows startup context passed.");
      return;
    }
    const studio = select(pins, process.execPath);
    const project = select(platformRoot, projectNode);
    assert.equal(studio.version, release.runtime.node);
    assert.equal(studio.npmVersion, release.runtime.npm);
    const env = { ...process.env, npm_config_offline: "true" };
    const output = process.env.AWS_STUDIO_CANDIDATE;
    assert.ok(output && path.isAbsolute(output), "Choose an absolute AWS_STUDIO_CANDIDATE directory.");
    const name = `aws-studio-${studioVersion}-distribution.tar.gz`;
    const archive = path.join(output, name);
    if (mode === "pack") {
      // A host-only patch must retain the already published framework bytes.
      const selection = readStarterSelection();
      const starter = path.join(scratch, "starter");
      writeStarterFiles(starter, readStarterFiles(selection));
      const framework = path.join(starter, "vendor", `aws-studio-${release.frameworkVersion}.tgz`);
      mkdirSync(output);
      npm(studio, ["run", "pack:studio", "--", output, framework], platformRoot, env);
      const { sha256 } = readDistributionArchive(archive);
      writeFileSync(path.join(output, "SHA256SUMS"), `${sha256}  ${name}\n`);
      if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, `sha256=${sha256}\nversion=${studioVersion}\n`);
      console.log(`Candidate ${name} SHA-256 ${sha256}`);
    } else {
      const digest = process.env.AWS_STUDIO_CANDIDATE_SHA256;
      assert.match(digest ?? "", /^[0-9a-f]{64}$/);
      readDistributionArchive(archive, digest);
      assert.equal(readFileSync(path.join(output, "SHA256SUMS"), "utf8"), `${digest}  ${name}\n`);
      const evidence = path.join(scratch, "evidence");
      try {
        execFileSync(studio.node, [path.join(platformRoot, "scripts/verify-studio-distribution.mjs"),
          archive, studio.node, project.node, evidence], {
          cwd: platformRoot, env, stdio: "inherit", windowsHide: true,
        });
      } finally {
        const log = path.join(evidence, "evidence.jsonl");
        if (existsSync(log)) process.stdout.write(readFileSync(log));
      }
    }
  }
}

try {
  await main();
} finally {
  rmSync(scratch, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
}
