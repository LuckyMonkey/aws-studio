import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import { clientFileOwner, clientLayoutOf, type ClientLayout } from "aws-studio/contract-chain/ownership";
import type { AgentWorkspace, SourceManifest } from "aws-studio/source/workspace";
import { CONTRACT_STAGE_POLICIES, type ContractStage } from "../../shared/contract-propagation";
import { AgentRuntimeError } from "./store";

const CLIENT_SOURCE = "client-app/src/";
const CODEGEN = "codegen.ts";

function codegenSource(root: string, manifest: SourceManifest): string | null {
  const entry = manifest.files[CODEGEN];
  if (!entry) return null;
  const bytes = readFileSync(path.join(root, CODEGEN));
  if (createHash("sha256").update(bytes).digest("hex") !== entry.hash) throw new AgentRuntimeError(409, "Saved source changed. Refresh this candidate and validate again.");
  return bytes.toString("utf8");
}

/**
 * The client layout of the developer's saved checkout, bound to the bytes the
 * candidate started from. A contract task's own edits to codegen.ts never
 * decide what that task may write.
 */
export function baselineClientLayout(workspace: AgentWorkspace): ClientLayout {
  return clientLayoutOf(codegenSource(workspace.repositoryRoot, workspace.baseline));
}

/** Refuse a candidate that moves the project to another client layout. */
export function assertClientLayoutUnchanged(workspace: AgentWorkspace, candidate: SourceManifest, layout: ClientLayout): void {
  if (JSON.stringify(candidate.files[CODEGEN]) === JSON.stringify(workspace.baseline.files[CODEGEN])) return;
  const next = clientLayoutOf(codegenSource(workspace.workingDirectory, candidate));
  if (next !== layout) throw new AgentRuntimeError(422, `Contract tasks cannot change the client layout from ${layout} to ${next}: the layout decides which files under client-app/src/api are application code. Restore the Codegen documents; moving a project between layouts is a reviewed migration.`);
}

/** Application code under client-app/src: components, routes, hooks, and in the operations layout anything beside the operations. */
export function isApplicationClientFile(name: string, layout: ClientLayout): boolean {
  if (!name.startsWith(CLIENT_SOURCE)) return false;
  const owner = clientFileOwner(name, layout);
  return owner !== "contract" && owner !== "generated";
}

/**
 * May a contract task for `stage` change `name`? Each stage is bounded by its
 * source roots, and no stage may change application code under
 * client-app/src, whatever its roots: a consumer the contract breaks is
 * reported to the developer, never repaired by the propagation agent. Codegen
 * output stays writable because the Codegen check compares it with
 * deterministic generation.
 */
export function contractStageMayWrite(stage: ContractStage, name: string, layout: ClientLayout): boolean {
  const roots = CONTRACT_STAGE_POLICIES[stage].sourceRoots;
  if (!roots.some(root => root.endsWith("/") ? name.startsWith(root) : name === root)) return false;
  return !isApplicationClientFile(name, layout);
}

/** The refusal for an application file, naming it and what to do instead. */
export function applicationFileRefusal(name: string): AgentRuntimeError {
  return new AgentRuntimeError(422, `Contract tasks cannot change ${name}: it is application code. Restore it, and report the consumer and the contract change that affects it so the developer can decide.`);
}
