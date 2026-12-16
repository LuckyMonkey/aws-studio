import { spawn } from "node:child_process";
import { readdirSync } from "node:fs";
import { findProjectToolchain, projectToolchainEnv } from "../packages/aws-studio/cli/project-node.mjs";
import { preparedTestProject, prepareTestProject } from "./prepare-test-project.mjs";
import { platformRoot } from "./test-project-source.mjs";

const options = process.argv.slice(2);
const useFrameworkRoot = options[0] === "--framework-root";
if (useFrameworkRoot) options.shift();
const [command, ...args] = options;
if (command !== "node" && command !== "npm") throw new Error("Choose node or npm, followed by command arguments.");
// npm passes a literal glob on Windows and expanded paths on POSIX. Partition
// the same test:unit input in both cases, leaving ordinary local runs intact.
const group = args.at(-1);
if (command === "node" && group?.startsWith("--studio-group=")) {
  const integration = new Set(["test/creation.test.ts", "test/editing-lifecycle.test.ts"]);
  // Run memory-intensive and deadline-sensitive fixtures alone on hosted Macs.
  // Other hosts keep these files in the ordinary unit group.
  const serial = new Set(process.platform === "darwin" ? [
    "test/agent-contract-runtime.test.ts", "test/agent-provider.test.ts", "test/isometric-ui.test.ts",
    "test/naming-source.test.ts", "test/server-lifecycle.test.ts",
  ] : []);
  const first = args.findIndex(arg => arg.startsWith("test/") && arg.endsWith(".test.ts"));
  if (first < 0 || !args.includes("--test") || !["--studio-group=unit", "--studio-group=edits", "--studio-group=macos"].includes(group))
    throw new Error("Unknown Studio test group.");
  const files = readdirSync("test").filter(name => name.endsWith(".test.ts")).map(name => "test/" + name).sort();
  const classify = file => integration.has(file) ? "--studio-group=edits" : serial.has(file) ? "--studio-group=macos" : "--studio-group=unit";
  const selected = files.filter(file => classify(file) === group);
  if (!selected.length || [...integration, ...serial].some(file => !files.includes(file)))
    throw new Error("Studio test partition is incomplete.");
  args.splice(first, args.length - first, ...selected);
  if (group === "--studio-group=macos") {
    const concurrency = args.findIndex(arg => arg.startsWith("--test-concurrency="));
    if (concurrency < 0) throw new Error("Expected explicit test concurrency.");
    args[concurrency] = "--test-concurrency=1";
  }
}
// A canceled native job loses the default reporter's end-of-run failure
// details. Emit each failing assertion with its test in Actions.
if (process.env.GITHUB_ACTIONS === "true" && command === "node" && args.includes("--test")
    && !args.some(arg => arg === "--test-reporter" || arg.startsWith("--test-reporter="))) {
  args.unshift("--test-reporter=tap");
  if (process.env.STUDIO_RELEASE_CHECKS === "1") {
    const reporter = new URL("../.github/scripts/required-tests.mjs", import.meta.url);
    args.unshift("--test-reporter=" + reporter.href, "--test-reporter-destination=stderr", "--test-reporter-destination=stdout");
  }
}
const inherited = process.env.AWS_STUDIO_TEST_PLATFORM === platformRoot
  ? preparedTestProject(process.env.AWS_STUDIO_TEST_PROJECT) : undefined;
const app = inherited ?? await prepareTestProject();
const toolchain = findProjectToolchain(platformRoot);
const env = projectToolchainEnv(toolchain);
for (const key of Object.keys(env)) {
  if (/^(?:npm_config_(?:workspace|workspaces|include_workspace_root|prefix|global)|FRAMEWORK_REPOSITORY_ROOT|FRAMEWORK_STUDIO_(?:AGENT_)?STATE_DIRECTORY|FRAMEWORK_EXPORT_DIRECTORY|FRAMEWORK_INPUTS_FILE|STUDIO_(?:PROJECT|REPOSITORY_ROOT)|FRAMEWORK_LOCAL_DATABASE_TEST|FRAMEWORK_DEVELOPMENT_LOG_DOCKER_TEST|STUDIO_DATABASE_LIVE|STUDIO_SQL_LIVE)$/i.test(key)) {
    delete env[key];
  }
}
const child = spawn(toolchain.node, command === "node" ? args : [toolchain.npm, ...args], {
  env: { ...env, AWS_STUDIO_TEST_PROJECT: app, AWS_STUDIO_TEST_PLATFORM: platformRoot,
    ...(useFrameworkRoot ? { FRAMEWORK_REPOSITORY_ROOT: app } : {}),
    npm_config_offline: "true", AWS_EC2_METADATA_DISABLED: "true", CHECKPOINT_DISABLE: "1" },
  stdio: "inherit",
  windowsHide: true,
});
const interrupt = () => child.kill("SIGINT"), terminate = () => child.kill("SIGTERM");
process.on("SIGINT", interrupt);
process.on("SIGTERM", terminate);
child.once("error", error => { process.stderr.write(error.message + "\n"); process.exitCode = 1; });
child.once("close", (code, signal) => {
  process.off("SIGINT", interrupt);
  process.off("SIGTERM", terminate);
  process.exitCode = code ?? (signal === "SIGINT" ? 130 : signal === "SIGTERM" ? 143 : 1);
  try { preparedTestProject(app); }
  catch (error) { process.stderr.write(error.message + "\n"); process.exitCode ||= 1; }
});
