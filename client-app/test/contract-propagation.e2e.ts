import { platformSourceRoot, testProjectRoot } from "../../scripts/test-project";
import assert from "./support/assert";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";
import { test } from "node:test";
import { spawnOwnedProcess } from "aws-studio/cli/owned-process.cjs";
import type { RealContractPropagationEvidence } from "./support/real-contract-propagation";
import { assertContractFixtureRuntime } from "./support/contract-fixture-runtime";

// With concurrent installed-tree checks, macOS reached saved-source API proof
// after 25 minutes and timed out at 30 before the final independent CLI pass.
// Windows took 117 minutes. Keep the per-command and stage limits separate.
const contractTimeout = (process.platform === "win32" ? 150 : 60) * 60_000;

function verifyPropagation(title: string, guided = false) {
  test(title, { timeout: contractTimeout }, async t => {
    assertContractFixtureRuntime();
    const directory = await mkdtemp(path.join(tmpdir(), "studio-contract-e2e-runner-")), artifact = path.join(directory, "evidence.json");
    const loader = pathToFileURL(createRequire(path.join(platformSourceRoot, "package.json")).resolve("tsx")).href;
    // node:test's async-resource tracking makes the real installed-tree capture
    // disproportionately expensive. The fixed owned child runs the same complete
    // production workflow, without inheriting the test runner's instrumentation.
    const env: NodeJS.ProcessEnv = { PATH: [path.dirname(realpathSync(process.execPath)), process.env.PATH].filter(Boolean).join(path.delimiter), TSX_DISABLE_CACHE: "1", NO_COLOR: "1", FORCE_COLOR: "0", TMPDIR: directory, TMP: directory, TEMP: directory };
    for (const name of ["SystemRoot", "SYSTEMROOT", "WINDIR", "USERPROFILE", "LOCALAPPDATA"]) if (process.platform === "win32" && process.env[name]) env[name] = process.env[name];
    const child = spawnOwnedProcess(process.execPath, ["--import", loader, path.join(__dirname, "support/real-contract-propagation-runner.ts"), testProjectRoot, artifact, ...(guided ? ["--guided"] : [])], { cwd: platformSourceRoot, env, stdio: ["pipe", "pipe", "pipe"] });
    let diagnostics = "";
    const collect = (chunk: Buffer) => { diagnostics = (diagnostics + chunk.toString()).slice(-16_384); };
    child.stdout!.on("data", chunk => { collect(chunk); process.stdout.write(chunk); }); child.stderr!.on("data", collect);
    const abort = () => child.kill("SIGTERM"); t.signal.addEventListener("abort", abort, { once: true });
    t.after(async () => {
      t.signal.removeEventListener("abort", abort);
      if (child.exitCode === null && child.signalCode === null) { const closed = new Promise(resolve => child.once("close", resolve)); child.kill("SIGTERM"); await closed; }
      await rm(directory, { recursive: true, force: true });
    });
    const code = await new Promise<number | null>((resolve, reject) => { child.once("error", reject); child.once("close", resolve); });
    assert.equal(code, 0, diagnostics);
    const bytes = await readFile(artifact); assert.ok(bytes.length < 64 * 1024);
    const evidence = JSON.parse(bytes.toString()) as RealContractPropagationEvidence;
    assert.deepEqual(evidence.stages, ["api", "codegen", "client"]);
    assert.equal(evidence.providerTurns, 2);
    assert.equal(evidence.savedSourceInitiallyRejected, true);
    assert.ok(evidence.independentChecks.length > 0 && evidence.independentChecks.every(check => check.endsWith(": passed")));
    assert.deepEqual(evidence.finalConfidence, ["verified", "verified", "verified"]);
    assert.equal(evidence.sourceAuthorityUnchanged, true);
    assert.equal(evidence.cliExitCode, 0, "the independent CLI gate enforces the same complete saved-source proof");
  });
}
verifyPropagation("real offline Prisma-to-consumer propagation integrates one candidate and explicitly renews saved-source proof");
// Native sandbox availability is host-specific. Keep the portable release gate above unconditional.
if (process.env.AWS_STUDIO_TEST_NATIVE_PROPAGATION === "1") verifyPropagation("guided propagation through native saved-source finalization", true);
