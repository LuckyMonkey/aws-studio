import { spawnSync } from "node:child_process";
import { readdirSync } from "node:fs";
import { availableParallelism } from "node:os";
import path from "node:path";
import { preparedTestProject, prepareTestProject } from "./prepare-test-project.mjs";
import { platformRoot } from "./test-project-source.mjs";
import { slowTests } from "./test-tiers.mjs";

// `npm test` runs every test file except the measured slow ones listed in
// test-tiers.mjs. `npm run test:slow` runs those files and the end-to-end
// suites. `npm run verify` and release qualification run everything.
// Suites with identical Node flags share one pool, so no suite waits on
// another's last few files with idle cores.
const suites = [
  { name: "framework", cwd: "packages/aws-studio", node: ["--import", "tsx"], files: ["test", "database/test", "local/invocation/test"] },
  { name: "framework-root", cwd: "packages/aws-studio", frameworkRoot: true, node: ["--import", "tsx"], files: ["test/cdk", "local/api/test", "local/websocket/test"] },
  { name: "studio", cwd: "client-app", node: ["--conditions=development", "--import", "./test/support/register-css.mjs", "--import", "tsx"], files: ["test"], slowConcurrency: 2 },
];
// These whole suites install and verify real applications. They stay slow.
const endToEnd = [
  { name: "contract-propagation", cwd: "client-app", node: ["--import", "tsx"], explicit: ["test/contract-propagation.e2e.ts"] },
  { name: "external-project", cwd: "client-app", node: ["--import", "tsx"], explicit: ["test/external-project.e2e.ts"] },
];

function testFiles(suite) {
  return suite.files.flatMap(directory => readdirSync(path.join(platformRoot, suite.cwd, directory))
    .filter(name => name.endsWith(".test.ts")).sort().map(name => `${directory}/${name}`));
}

/** Every listed slow file must exist, so the fast tier cannot silently grow a gap. */
function checkTiers() {
  const known = new Set(suites.flatMap(suite => testFiles(suite).map(file => `${suite.cwd}/${file}`)));
  const missing = Object.keys(slowTests).filter(file => !known.has(file));
  if (missing.length) throw new Error(`test-tiers.mjs lists missing test files: ${missing.join(", ")}`);
  for (const [file, reason] of Object.entries(slowTests)) if (typeof reason !== "string" || !reason.trim()) throw new Error(`Give the measured cause for slow test ${file}.`);
}

async function main(tier) {
  if (tier !== "fast" && tier !== "slow") throw new Error("Choose fast or slow.");
  checkTiers();
  const env = { ...process.env };
  if (env.AWS_STUDIO_TEST_PLATFORM !== platformRoot || !env.AWS_STUDIO_TEST_PROJECT) {
    env.AWS_STUDIO_TEST_PROJECT = await prepareTestProject(platformRoot, env);
    env.AWS_STUDIO_TEST_PLATFORM = platformRoot;
  }
  const workers = Math.max(1, availableParallelism() - 1);
  const plan = suites.map(suite => {
    const files = testFiles(suite).filter(file => (tier === "slow") === Object.hasOwn(slowTests, `${suite.cwd}/${file}`));
    const concurrency = tier === "fast" ? workers : Math.min(workers, suite.slowConcurrency ?? workers);
    return { ...suite, files, concurrency };
  }).filter(suite => suite.files.length);
  if (tier === "slow") plan.push(...endToEnd.map(suite => ({ ...suite, files: suite.explicit, concurrency: 1 })));

  // Suites run one at a time. Running them side by side saved seconds but
  // overloaded the CPU enough to break UI tests' one-second waits.
  const started = performance.now(), results = [];
  for (const suite of plan) {
    const began = performance.now();
    const args = [path.join(platformRoot, "scripts/with-test-project.mjs"), ...(suite.frameworkRoot ? ["--framework-root"] : []),
      "node", ...suite.node, "--test", `--test-concurrency=${suite.concurrency}`, ...suite.files];
    const run = spawnSync(process.execPath, args, { cwd: path.join(platformRoot, suite.cwd), env, stdio: "inherit", windowsHide: true });
    if (run.error) throw run.error;
    results.push({ name: suite.name, files: suite.files.length, status: run.status ?? 1, seconds: (performance.now() - began) / 1000 });
  }
  preparedTestProject(env.AWS_STUDIO_TEST_PROJECT);
  for (const result of results) {
    console.log(`[${tier}] ${result.name}: ${result.files} files, exit ${result.status}, ${result.seconds.toFixed(0)}s`);
  }
  console.log(`[${tier}] ${results.reduce((sum, result) => sum + result.files, 0)} files in ${((performance.now() - started) / 1000).toFixed(0)}s`);
  return results.some(result => result.status !== 0) ? 1 : 0;
}

try { process.exitCode = await main(process.argv[2]); }
catch (error) { process.stderr.write(error.message + "\n"); process.exitCode = 1; }

