import { mkdtemp, rm } from "node:fs/promises";
import { realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { assertCapturedAuthoredDocuments } from "aws-studio/contract-chain/authored-documents";
import { readCIObservation } from "aws-studio/contract-chain/ci-observation";
import { currentReviewRecord, parseReviewRecord, REVIEW_RECORD_FILE, sdlSurface } from "aws-studio/contract-chain/core";
import { recordContents } from "aws-studio/contract-chain/inspector";
import { dependencyMetadataAsync } from "aws-studio/contract-chain/dependencies";
import { chainPublicationVersion, runtimeContractHash } from "aws-studio/contract-chain/evaluation";
import { CONTRACT_INSPECTION_TIMEOUT_MS } from "aws-studio/contract-chain/inspection-budget";
import { withLedgerEntries } from "aws-studio/contract-chain/ledger";
import { CONTRACT_PROOF_POLICY_ID, fixedContractBytes } from "aws-studio/contract-chain/portable-identity";
import { sourceFingerprints } from "aws-studio/contract-chain/source-fingerprints";
import { linkDependencies } from "aws-studio/source/dependency-links";
import { writeSourceChange } from "aws-studio/source/io";
import type { CommandSpec } from "aws-studio/source/process";
import { withSourceRead, withSourceWrite } from "aws-studio/source/source-gate";
import { changedAgentSourceFiles, prepareAgentWorkspace, readSourceManifest } from "aws-studio/source/workspace";
import { checkContractPolicy } from "../agent-runtime/contract-control";
import { SourceJournal } from "../edits/journal";
import { projectCliEntry } from "../project-cli";
import { resolveProjectInstallation } from "../project-release";
import { projectRuntime, projectRuntimeEnvironment } from "../project-runtime";
import { ACCESS_POLICY_FILE, CONTRACT_OUTPUT_FILES } from "./codegen-files";
import { PRIVATE_MODEL_TEST, privateModelPlan } from "./private-models";
import { ledgerText, publishGeneratedFiles, readCodegenOutputs } from "./regenerate";

type Result = { exitCode: number | null; stdout: string; stderr: string };
type Step = (spec: CommandSpec, timeout?: number) => Promise<Result>;
const required = {
  database: ["database/compiled-emitted"],
  api: ["api/behavior-types-schema"],
  codegen: ["codegen/schema-documents-outputs"],
  client: ["client/cache-transport", "consumers/types", "integration/persisted-limits"],
};

/** A checkout gate can be pending solely for human review. An exit code alone never decides that. */
export function checkedUpdate(result: Result, policy: string, node: string) {
  if (result.exitCode === null) throw new Error("Checkout verification was interrupted or timed out. Run npm run contract:check to diagnose the interruption.");
  let report;
  try { report = readCIObservation(JSON.parse(result.stdout)); }
  catch { throw new Error("The project returned no complete checkout report. Run npm run contract:check to diagnose the installation."); }
  if (report.authority !== "checkout" || report.policy.id !== CONTRACT_PROOF_POLICY_ID || report.policy.digest !== policy || report.node !== node) throw new Error("The project verifier or Node version changed. Restart with the matching Studio and project installation.");
  for (const stage of report.stages) {
    const checks = required[stage.stage];
    const missing = checks.filter(id => !stage.checks.some(check => check.id === id && check.outcome === "passed"));
    if (!stage.current || missing.length || stage.checks.length !== checks.length || stage.status === "failed" || stage.status === "unavailable") {
      const details = stage.diagnostics.filter(item => item.message.startsWith("Independent ") && item.message.includes(" reported ")).map(item => item.message);
      const hint = stage.stage === "api" ? " For a storage change, review the offline migration plan and access tests." : "";
      throw new Error(`Check failed or incomplete for ${missing.join(", ") || stage.stage}. ${details[0] ?? stage.action}${hint} Use Check again for details.`);
    }
  }
  if (!(result.exitCode === 0 && report.outcome === "verified" || result.exitCode === 1 && report.outcome === "pending")) throw new Error("Checkout verification did not complete. Run npm run contract:check to inspect the failure.");
  return report.outcome;
}

function contents(root: string, name: string): string | null {
  const bytes = fixedContractBytes(root, name, true);
  if (!bytes) return null;
  const text = bytes.toString("utf8");
  if (text.includes("\0") || !Buffer.from(text).equals(bytes)) throw new Error(`Expected UTF-8 source in ${name}.`);
  return text;
}

function review(root: string) {
  const before = recordContents(root);
  const record = currentReviewRecord(before === null ? null : parseReviewRecord(before));
  return { before, record };
}

/** Explicit project command, independent of Coding and of Studio's native review authority.
 * Stage both generators together. Publish their fixed files under one recovery journal, then
 * release the writer for the project's own checkout gate. Never issue or renew a receipt. */
export async function updateContract(root: string, signal: AbortSignal, run: Step, privateDigest?: string, phase?: (message: string) => void): Promise<string> {
  signal.throwIfAborted();
  const journal = new SourceJournal(root);
  const scratch = await mkdtemp(path.join(realpathSync(tmpdir()), "studio-contract-update-"));
  const execute = async (runtime: ReturnType<typeof projectRuntime>, display: string, cwd: string, args: string[], verify = false) => {
    signal.throwIfAborted();
    const env = projectRuntimeEnvironment(runtime, {
      HOME: scratch, USERPROFILE: scratch, TMPDIR: scratch, TMP: scratch, TEMP: scratch, APPDATA: scratch, LOCALAPPDATA: scratch,
      SystemRoot: process.env.SystemRoot, WINDIR: process.env.WINDIR, LANG: "en_US.UTF-8",
      FRAMEWORK_REPOSITORY_ROOT: cwd, NO_COLOR: "1", TSX_DISABLE_CACHE: "1", CHECKPOINT_DISABLE: "1", DO_NOT_TRACK: "1", PRISMA_DISABLE_TELEMETRY: "1", AWS_EC2_METADATA_DISABLED: "true",
    });
    const result = await run({ file: runtime.node, args, cwd, env, display }, verify ? CONTRACT_INSPECTION_TIMEOUT_MS : undefined);
    signal.throwIfAborted();
    if (!verify && result.exitCode !== 0) {
      const log = [result.stderr, result.stdout].join("\n").trim();
      const diagnostics = log.split(/\r?\n/).filter(line => /\bAG-[A-Z-]+:/.test(line));
      throw new Error(`${display} stopped before publication. ${(diagnostics.length ? diagnostics.join("\n") : log).slice(-3000)}`);
    }
    return result;
  };
  const changed = "Contract inputs changed during the update. Run Update contract again on the latest saved files.";
  const guard = (stamp: string) => {
    signal.throwIfAborted();
    if (journal.pending().length) throw new Error("Resolve interrupted source writes before updating the contract.");
    if (chainPublicationVersion(root) !== stamp) throw new Error(changed);
  };
  try {
    const dependencies = await dependencyMetadataAsync(root, signal);
    const { workspace, stamp, inventory, policy, runtime, cli, loader } = await withSourceRead(root, async () => {
      const stamp = chainPublicationVersion(root);
      resolveProjectInstallation(root);
      const policy = checkContractPolicy(root);
      if ("code" in policy) throw new Error(policy.message);
      const runtime = projectRuntime(root), cli = projectCliEntry(root);
      const [major, minor, patch] = runtime.version.split(".").map(Number);
      if (!(major === 24 && (minor! > 22 || minor === 22 && patch! >= 2))) throw new Error("Checkout verification requires Node 24.22.2 or later on the 24.x line. Check the project's runtime before updating.");
      const loader = pathToFileURL(createRequire(path.join(root, "package.json")).resolve("tsx")).href;
      review(root); // Refuse an unreadable record before generating anything.
      const inventory = privateDigest !== undefined ? privateModelPlan(root) : undefined;
      if (privateDigest !== undefined && (!inventory || inventory.digest !== privateDigest)) throw new Error("The private model list changed. Review the current list before updating.");
      const workspace = await prepareAgentWorkspace(root, { storageDirectory: scratch, copyDependencies: false, signal });
      assertCapturedAuthoredDocuments(root, workspace.baseline.files);
      guard(stamp);
      return { workspace, stamp, inventory, policy, runtime, cli, loader };
    });
    const { workingDirectory: copy, baseline } = workspace;
    linkDependencies(root, copy, Object.keys(baseline.files).map(name => path.join(root, name)));
    phase?.("Generating Prisma and Access Graph outputs…");
    await execute(runtime, "Prisma and Access Graph generation", copy, [cli, "db:generate"]);
    const generated = readSourceManifest(copy), database = runtimeContractHash(copy);
    if (changedAgentSourceFiles(baseline, generated).some(change => change.path !== ACCESS_POLICY_FILE)) throw new Error("Database generation changed authored files. No outputs were published.");
    const artifact = path.join(scratch, "codegen.json");
    const worker = fileURLToPath(new URL("./codegen-worker.ts", import.meta.url));
    phase?.("Generating GraphQL types and persisted operations…");
    const codegen = await execute(runtime, "GraphQL Codegen", copy, ["--import", loader, worker, artifact]);
    const outputs = readCodegenOutputs(artifact, codegen.stdout);
    if (readSourceManifest(copy).digest !== generated.digest || runtimeContractHash(copy) !== database) throw new Error("GraphQL generation changed its inputs. No outputs were published.");
    for (const name of CONTRACT_OUTPUT_FILES) if (!outputs.has(name)) {
      const text = contents(copy, name);
      if (!text) throw new Error(`The project generator did not produce ${name}. Check the installed framework.`);
      outputs.set(name, text);
    }
    if (inventory) {
      const { types } = sdlSurface(outputs.get("client-app/src/api/generated/schema.graphql")!);
      if (inventory.models.some(model => Object.hasOwn(types, model))) throw new Error("A proposed private model has a GraphQL type. Review its API binding and access settings before propagating.");
      outputs.set(PRIVATE_MODEL_TEST, inventory.after);
    }
    phase?.("Checking for concurrent edits before writing generated files…");
    if (await dependencyMetadataAsync(root, signal) !== dependencies) throw new Error(changed);
    const checked = await withSourceWrite(root, async () => {
      const changes = [...outputs].map(([relative, after]) => ({
        relative, before: relative === PRIVATE_MODEL_TEST && inventory ? inventory.before : contents(root, relative), after,
      })).filter(item => item.before !== item.after);
      // Check the snapshot after capturing every expected pre-write value.
      // Each write also compares those bytes in case an editor races publication.
      guard(stamp);
      publishGeneratedFiles(root, journal, changes, "contract-output", () => {
        const after = readSourceManifest(root);
        assertCapturedAuthoredDocuments(root, after.files);
        if (changedAgentSourceFiles(baseline, after).some(change => !outputs.has(change.path))
          || [...outputs].some(([name, text]) => contents(root, name) !== text)) throw new Error(changed);
      });
      return chainPublicationVersion(root);
    });
    try {
      phase?.("Running offline API, GraphQL and React Query checks, including consumer types…");
      const result = await execute(runtime, "Offline contract checks", root, [cli, "verify", "--json"], true);
      const outcome = checkedUpdate(result, policy.digest, runtime.version);
      phase?.("Rechecking saved inputs before recording the hashes…");
      if (await dependencyMetadataAsync(root, signal) !== dependencies) throw new Error(changed);
      return await withSourceWrite(root, async () => {
        guard(checked);
        const { before, record } = review(root);
        const nodes = sourceFingerprints(root);
        const stages = (["api", "codegen", "client"] as const).filter((stage, index) => {
          const upstream = nodes[index]!.fingerprint, output = nodes[index + 1]!.fingerprint;
          return upstream.status !== "available" || output.status !== "available" || record.ledger?.[stage]?.source !== upstream.value || record.ledger?.[stage]?.output !== output.value;
        });
        if (stages.length) {
          const next = withLedgerEntries(record, nodes, stages, new Date().toISOString());
          guard(checked);
          writeSourceChange(root, path.join(root, REVIEW_RECORD_FILE), before, ledgerText(next));
        }
        return (inventory ? "Updated the private model inventory. " : "") + "Contract hashes match. Offline checks passed through React Query, consumer types and persisted operations." +
          (outcome === "pending" ? " Approval is pending. Choose Check again to review saved source." : " Existing approvals were preserved.");
      });
    } catch (error) {
      throw new Error(`${inventory ? "The private model inventory was updated. " : ""}Generated files are in place. No new hashes or approvals were recorded. ${error instanceof Error ? error.message : "Verification stopped."}`);
    }
  } finally { await rm(scratch, { recursive: true, force: true }); }
}
