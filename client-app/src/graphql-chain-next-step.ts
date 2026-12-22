import type { ChainNodeId, GraphQLChain, LinkId } from "aws-studio/contract-chain/graphql-chain";
import { codingTaskActive, type CodingTask } from "../shared/agent-runtime";
import { CONTRACT_STAGES, contractStageForLink, type ContractStage } from "../shared/contract-propagation";
import { codingContractProofProblem } from "./coding-presentation";
import { chainStatus, hasModelChanges, stageSettled, stageStatus, type ChainAvailability, type ChainStatus } from "./graphql-chain";

export type ChainAction = "update" | "check" | "baseline" | "codegen" | "review" | "propagate" | "draft" | "task";

/** Where the chain stands and what the developer does about it: the header's one sentence and one filled button. */
export interface ChainNextStep {
  readonly message: string;
  /** Absent when nothing is left to do, or when the step cannot start yet. */
  readonly action?: ChainAction;
  /** Names the `task` action. It opens the run in Coding; the words say what the developer finds there. */
  readonly label?: string;
  /** An agent run owns the next step, so starting another would compete with it. */
  readonly exclusive?: true;
}

export interface ChainNextStepInput {
  readonly chain?: GraphQLChain;
  readonly availability: ChainAvailability;
  /** Saved source is being read or checked. */
  readonly checking: boolean;
  /** The first baseline review can be recorded. */
  readonly baseline: boolean;
  /** The generator or its proof renewal can run now. */
  readonly codegen?: "renew" | "regenerate";
  /** A checked stage is waiting for its review. */
  readonly review?: Exclude<ContractStage, "codegen">;
  /** A guided run can start from this evidence. */
  readonly propagate: boolean;
  readonly task?: CodingTask;
  readonly taskHistoryUnavailable?: boolean;
  readonly work?: "renew" | "regenerate" | "update";
}

const linkIds: readonly LinkId[] = ["prisma-pothos", "pothos-generated", "generated-client"];
/** Mid-sentence and leading forms; the chain's own captions name the layers. */
const stageSubjects: Readonly<Record<ContractStage, string>> = { api: "the API", codegen: "generated GraphQL", client: "client operations" };
const changedLayers: Readonly<Record<ChainNodeId, string>> = {
  prisma: "The database contract changed.", pothos: "The Pothos schema changed.", generated: "Generated GraphQL changed.", client: "Client operations changed.",
};
const layers: Readonly<Record<LinkId, readonly [ChainNodeId, ChainNodeId]>> = {
  "prisma-pothos": ["prisma", "pothos"], "pothos-generated": ["pothos", "generated"], "generated-client": ["generated", "client"],
};
const regenerate: ChainNextStep = { message: "Generated GraphQL is out of date. Regenerate it from saved source.", action: "codegen" };

/** A run that is working, waiting for the developer or holding saved source. It leads whatever the chain's own evidence says. */
function currentRun(task: CodingTask, superseded: boolean): ChainNextStep | undefined {
  const contract = task.contract!, subject = stageSubjects[contract.stage];
  if (task.status === "recovery_required") return { message: "An agent update stopped while it was being applied. Recover it before you continue.", action: "task", label: "Recover agent update", exclusive: true };
  if (task.status === "waiting_for_permission") return { message: "The agent needs your permission to continue. Nothing is applied until you approve it.", action: "task", label: "View agent request", exclusive: true };
  if (task.status === "integrating") return { message: "Studio is applying the agent’s update to your saved files.", action: "task", label: "View agent progress", exclusive: true };
  if (codingTaskActive(task)) return { message: `The agent is working on ${subject}, stage ${CONTRACT_STAGES.indexOf(contract.stage) + 1} of 3. Nothing is applied until you approve it.`, action: "task", label: "View agent progress", exclusive: true };
  if (task.status === "completed" && contract.approval?.status === "checking") return { message: "The agent’s update is applied. Studio is checking your saved files.", action: "task", label: "View applied task", exclusive: true };
  if (task.status !== "awaiting_review" || superseded) return undefined;
  return { action: "task", label: "Review agent update", exclusive: true, message: contract.status !== "ready" ? `The agent paused at ${subject}. Review its work to continue.`
    : codingContractProofProblem(task) ? "The agent’s update needs fresh checks before it can be applied."
    : "The agent’s update passed its checks. Review it before anything is applied." };
}

/** A run that stopped short. Its result stays in Coding, and the developer can still take another route. */
function stoppedRun(task: CodingTask, superseded: boolean): ChainNextStep | undefined {
  const contract = task.contract!;
  if (task.status === "conflicted" || task.status === "awaiting_review" && superseded) return { message: "Saved source changed after the agent started. Open its update to refresh it.", action: "task", label: "Open agent update" };
  // A stopped run for older source says nothing about the current chain.
  if (superseded || !["failed", "interrupted"].includes(task.status)) return undefined;
  const untouched = !task.sourceOutcome || task.sourceOutcome === "unchanged" ? " Nothing was applied." : "";
  return task.status === "failed" ? { message: `The agent stopped at ${stageSubjects[contract.stage]}.${untouched}`, action: "task", label: "See what failed" }
    : { message: `The agent was interrupted at ${stageSubjects[contract.stage]}.${untouched}`, action: "task", label: "Open agent run" };
}

/** Before a check only recorded hashes are known, so the sentence names what moved and claims nothing more. */
function uncheckedStep(statuses: readonly ChainStatus[], codegen: ChainNextStepInput["codegen"]): ChainNextStep {
  const open = statuses.findIndex(status => !stageSettled(status)), label = statuses[open]?.label;
  if (open < 0) return { action: "check", message: statuses.every(status => status.label !== "Hashes match")
    ? "Approved, and nothing has changed since. Check again to verify it here."
    : "Recorded hashes match your files. Check again to verify the contract and find any open reviews." };
  if (open === 0 && label === "Upstream changed") return { action: "update", message: "The database contract changed. Regenerate and check through React Query." };
  if (label === "Regeneration needed" && codegen === "regenerate") return regenerate;
  if (label === "Not recorded") return { message: "This contract is not fully recorded yet. Check again to see what to review.", action: "check" };
  const [from, to] = layers[linkIds[open]!];
  const changed = label === "Upstream changed" ? changedLayers[from] : label === "Output changed" ? changedLayers[to] : label === "Regeneration needed" ? "Generated GraphQL is out of date." : "Saved source needs checking.";
  return { message: `${changed} Check again to see what each stage needs.`, action: "check" };
}

/** After a check, the earliest unapproved stage decides. Later stages follow from it. */
function checkedStep(chain: GraphQLChain, { baseline, codegen, review, propagate }: ChainNextStepInput): ChainNextStep {
  if (baseline) return { message: "All checks passed. Record the first review to approve all three stages.", action: "baseline" };
  const link = linkIds.map(id => chain.links.find(item => item.id === id)).find(item => item?.confidence.status !== "verified");
  if (!link) return { message: "All stages approved. Saved source and independent checks agree." };
  const stage = contractStageForLink(link.id), action: ChainAction = propagate ? "propagate" : "draft";
  if (stage === "codegen" && codegen === "renew") return { message: "The generated files are already correct. Renew the Codegen proof to approve them.", action: "codegen" };
  if (review && review === stage) return { message: `${review === "api" ? "The API is" : "Client operations are"} ready for your review. Record your decisions to approve this stage.`, action: "review" };
  if (link.id === "pothos-generated" && link.checks.documents.status === "failed" && link.checks.documents.diagnostics.some(item => item.code === "INVALID_DOCUMENT"))
    return { message: "A client operation is invalid, so GraphQL can’t be generated. Fix it, or propagate with an agent.", action };
  if (link.id === "pothos-generated" && link.state.status === "out-of-date" && codegen === "regenerate") return regenerate;
  const database = chain.verification.database;
  if (stage === "api" && database.status !== "passed" && database.diagnostics.some(item =>
    ["GENERATED_DATABASE_STALE", "GENERATED_DATABASE_TYPES_STALE", "GENERATED_ACCESS_GRAPH_STALE", "GENERATED_ROLE_POLICIES_STALE", "GENERATED_CLIENT_ACCESS_STALE", "GENERATED_CONTRACT_UNAVAILABLE"].includes(item.code)
    || item.code === "VALIDATION_UNAVAILABLE" && /^(?:Generated access settings are missing\.|The generated Access Graph artifact is missing\.)/.test(item.message)))
    return { action: "update", message: "Database outputs need regeneration. Update the contract to rebuild them and check downstream consumers." };
  if (link.confidence.status === "failed") return { message: `Checks failed for ${stageSubjects[stage]}. Fix the problem, or propagate the change with an agent.`, action };
  if (link.confidence.status === "unavailable") return { message: `Checks could not run for ${stageSubjects[stage]}. Resolve the cause, then check again.`, action: "check" };
  if (link.id === "prisma-pothos" && hasModelChanges(link)) return { action, message: `${chainStatus(link).label} since the last review. ${link.actions.some(item => item.kind === "acknowledge" && item.scope.kind === "model")
    ? "Mark the change reviewed if the API stays the same, or propagate it with an agent." : "Update the API, or propagate the change with an agent."}` };
  return { message: `${stage === "api" ? "The API needs" : stage === "codegen" ? "Generated GraphQL needs" : "Client operations need"} work before the chain can be approved. Update it yourself, or use an agent.`, action };
}

/**
 * One decision for the whole chain header, so its sentence and its filled button can never disagree. Work in
 * progress comes first, then anything that blocks reading the evidence, then an agent run, then the chain itself.
 */
export function chainNextStep(input: ChainNextStepInput): ChainNextStep {
  const { chain, availability, checking, codegen, task, taskHistoryUnavailable, work } = input;
  if (work === "update") return { action: "update", message: "Updating Prisma, Access Graph and GraphQL, then running offline tests and checking React Query consumers…" };
  if (work) return { message: work === "renew" ? "Renewing the Codegen proof…" : "Regenerating GraphQL from the saved schema and operations…", action: "codegen" };
  if (availability === "loading") return { message: "Reading saved contract hashes…", action: "check" };
  if (checking) return { message: chain?.inspection?.status === "checking" && chain.inspection.message || "Checking the contract chain in the background…", action: "check" };
  if (!chain || availability === "failed") return { message: "The saved contract could not be read. Check again to retry.", action: "check" };
  const stale = chain.inspection?.status === "stale", failed = chain.inspection?.status === "failed";
  const approved = !stale && !failed && linkIds.every(id => chain.links.find(link => link.id === id)?.confidence.status === "verified");
  const run = task?.contract && (!approved || codingTaskActive(task) || task.status === "recovery_required" || task.contract.approval?.status === "checking") ? task : undefined;
  // Before a successful check the chain has no source revision to compare.
  const superseded = !stale && !failed && !!run && run.contract!.context.sourceRevision !== chain.revision;
  const running = run && currentRun(run, superseded);
  if (running) return taskHistoryUnavailable ? { message: "Task history is unavailable.", exclusive: true } : running;
  if (chain.inspection?.status === "failed" && chain.inspection.diagnostics?.some(item => item.code === "GENERATED_CONTRACT_UNAVAILABLE"))
    return { action: "update", message: "Database outputs are unavailable. Rebuild the contract and check the client." };
  if (chain.inspection?.status === "failed") return { message: "Check failed. See the contract details below.", action: "check" };
  const step = stale ? uncheckedStep(linkIds.map(id => stageStatus(chain, id, { availability: "available", checking: false, retained: true })), codegen)
    : chain.record === "invalid" ? { message: "The saved review record is invalid. Resolve graphql-chain.review.json, then check again.", action: "check" as const }
    : !taskHistoryUnavailable && !input.baseline && run && stoppedRun(run, superseded) || checkedStep(chain, input);
  return taskHistoryUnavailable ? { message: step.action === "update" ? step.message + " Task history is unavailable." : "Task history is unavailable.", ...(step.action === "propagate" ? {} : { action: step.action }) } : step;
}
