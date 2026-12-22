import type { ChainDiff, ChainLink, ChainNode, ChainNodeId, GraphQLChain, LinkId, PrismaModelShape } from "aws-studio/contract-chain/graphql-chain";

/** What each arrow does: one review, one generator, one review. Node captions name the layers. */
export const chainLinkNames: Readonly<Record<LinkId, string>> = {
  "prisma-pothos": "Pothos review",
  "pothos-generated": "Codegen",
  "generated-client": "Client review",
};

/**
 * A status's shape, drawn by ChainStatusIcon; colour is never the only cue. Each tone answers one question
 * with one shape: accept is approved (check), caution is the developer's move (triangle), quiet is not
 * settled yet (ring) and refuse is broken (cross). A stage with nothing to do in it is never caution.
 */
export type ChainStatusShape = "passed" | "failed" | "attention" | "pending" | "unknown" | "checking";
export type ChainStatusTone = "accept" | "caution" | "refuse" | "quiet";
export interface ChainStatus { readonly label: string; readonly shape: ChainStatusShape; readonly tone: ChainStatusTone }

/** A new model has its own no-review entry, even in an otherwise reviewed application. */
export function hasModelChanges(link: ChainLink): boolean {
  return link.id === "prisma-pothos" && (link.state.status === "changed" || link.state.status === "no-review" && (
    Object.values(link.models).some(model => model.status === "reviewed")
    || link.actions.some(action => action.kind === "acknowledge" && action.scope.kind === "model")
  ));
}

function fieldShape(field: PrismaModelShape["fields"][string]): string {
  return field.type + (field.nullability === "optional" ? "?" : "") + (field.access ? ` · ${field.access}` : "")
    + (field.default == null ? "" : ` · default ${field.default}`);
}

/** Keep protections visible on new fields and whole models, where there is no separate access diff. */
export function contractDiffValue(diff: ChainDiff, value: string | null): string {
  if (value === null) return "—";
  if (diff.surface !== "prisma") return value;
  try {
    const parsed = JSON.parse(value);
    if (typeof parsed?.type === "string" && ["required", "optional"].includes(parsed.nullability)) return fieldShape(parsed);
    if (Array.isArray(parsed) && (diff.path.endsWith(" access)") || diff.path.endsWith("(access policies)"))) return parsed.join("\n") || "None";
    if (parsed?.fields && parsed.relations && parsed.enums) {
      const model: PrismaModelShape = parsed;
      return [
        ...Object.entries(model.fields).map(([name, field]) => `${name} ${fieldShape(field)}`),
        ...Object.entries(model.relations).map(([name, relation]) => `${name} ${JSON.stringify(relation)}`),
        ...Object.entries(model.enums).map(([name, values]) => `enum ${name} · ${values.join(", ")}`),
        ...Object.entries(model.checks ?? {}).map(([name, check]) => `check ${name} · ${check}`),
        ...(model.policies ?? []).map(policy => `Access · ${policy}`),
        ...Object.entries(model.enumPolicies ?? {}).map(([name, policies]) => `Access · ${name} · ${policies.join(", ")}`),
      ].join("\n") || value;
    }
  } catch { /* Older checkers and plain Prisma values can use literal text. */ }
  return value;
}

/** Local evidence is inspectable even when its dependency proof is blocked. */
export function localChainStatus(link: ChainLink): ChainStatus {
  if (link.id === "prisma-pothos" && hasModelChanges(link)) {
    const models = Object.entries(link.models).filter(([, state]) => state.status === "changed" || state.status === "no-review");
    if (models.length === 1) {
      const [name, model] = models[0]!;
      return { label: `${name} ${model.status === "no-review" ? "added" : "changed"}`, shape: "attention", tone: "caution" };
    }
    if (models.length) return { label: `${models.length} models changed`, shape: "attention", tone: "caution" };
  }
  switch (link.state.status) {
    case "reviewed": return { label: "Reviewed", shape: "passed", tone: "accept" };
    case "current": return { label: "Current", shape: "passed", tone: "accept" };
    case "no-review": return { label: "No review recorded", shape: "attention", tone: "caution" };
    case "unknown": return { label: "Unknown", shape: "unknown", tone: "quiet" };
    case "invalid": return { label: "Invalid", shape: "failed", tone: "refuse" };
    case "out-of-date": return { label: "Out of date", shape: "attention", tone: "caution" };
    case "changed": return { label: "Changed since review", shape: "attention", tone: "caution" };
  }
}

const waitingForUpstream: ChainStatus = { label: "Waiting for upstream", shape: "pending", tone: "quiet" };

/** The rail reports end-to-end confidence, never a locally passing artifact alone. */
export function chainStatus(link: ChainLink): ChainStatus {
  switch (link.confidence?.status) {
    case "verified": {
      if (!["current", "reviewed"].includes(link.state.status)) return { label: "Unavailable", shape: "unknown", tone: "quiet" };
      return { label: "Approved", shape: "passed", tone: "accept" };
    }
    case "blocked": return waitingForUpstream;
    case "stale": {
      if (link.state.status === "unknown") return { label: "Check required", shape: "attention", tone: "caution" };
      if (["changed", "out-of-date"].includes(link.state.status) || hasModelChanges(link)) return localChainStatus(link);
      return { label: "Review required", shape: "attention", tone: "caution" };
    }
    case "failed": return { label: "Verification failed", shape: "failed", tone: "refuse" };
    default: return { label: "Unavailable", shape: "unknown", tone: "quiet" };
  }
}

const ledgerNodes: Readonly<Record<LinkId, readonly [ChainNodeId, ChainNodeId]>> = {
  "prisma-pothos": ["prisma", "pothos"],
  "pothos-generated": ["pothos", "generated"],
  "generated-client": ["generated", "client"],
};
const linkOrder = Object.keys(ledgerNodes) as LinkId[];
const regenerationNeeded: ChainStatus = { label: "Regeneration needed", shape: "attention", tone: "caution" };

/** A handoff compares the upstream output with the input this stage recorded. */
function handoffStatus(linkId: LinkId, nodes: readonly ChainNode[] | undefined): ChainStatus | undefined {
  const [fromId, toId] = ledgerNodes[linkId];
  const from = nodes?.find(node => node.id === fromId), to = nodes?.find(node => node.id === toId);
  if (from?.fingerprint.status !== "available" || to?.fingerprint.status !== "available") return undefined;
  if (!to.reviewedAgainst) return { label: "Not recorded", shape: "attention", tone: "caution" };
  if ((to.normalizedReviewedAgainst ?? to.reviewedAgainst) !== from.fingerprint.value) return { label: "Upstream changed", shape: "attention", tone: "caution" };
  return { label: "In sync", shape: "passed", tone: "accept" };
}

/**
 * A link's standing from the hash ledger alone: the downstream stage recorded the upstream hash it was
 * produced from and the output hash it saved. Both still matching current source means the link is in sync.
 */
export function ledgerStatus(linkId: LinkId, nodes: readonly ChainNode[] | undefined): ChainStatus | undefined {
  const handoff = handoffStatus(linkId, nodes);
  if (handoff?.shape !== "passed") return handoff;
  const to = nodes?.find(node => node.id === ledgerNodes[linkId][1]);
  if (to?.fingerprint.status !== "available") return undefined;
  if (!to.recordedOutput) return { label: "Not recorded", shape: "attention", tone: "caution" };
  if (to.recordedOutput !== to.fingerprint.value) return { label: "Output changed", shape: "attention", tone: "caution" };
  return handoff;
}

/** Codegen is mechanical. Current passing evidence and its verified API parent
 * can establish its approval without repeating generation or invoking an agent. */
export function codegenProofRecovery(chain: GraphQLChain | undefined): "renew" | undefined {
  if (chain?.inspection?.status !== "ready" || chain.fingerprints !== "ready") return;
  const generated = chain.links.find(link => link.id === "pothos-generated");
  const receipt = chain.proof.stages.find(stage => stage.stage === "codegen");
  if (chain.proof.stages.find(stage => stage.stage === "api")?.status !== "verified" || receipt?.status !== "stale"
    || generated?.state.status !== "current" || Object.values(generated.checks).some(check => check.status !== "passed")) return;
  return "renew";
}

function codegenNeedsRegeneration(chain: GraphQLChain | undefined): boolean {
  const link = chain?.links.find(item => item.id === "pothos-generated");
  if (link?.id === "pothos-generated") {
    if (link.checks.documents.status === "failed" && link.checks.documents.diagnostics.some(item => item.code === "INVALID_DOCUMENT")) return false;
    if (link.state.status === "out-of-date") return true;
  }
  const output = chain?.nodes.find(node => node.id === "generated");
  if (output?.recordedOutput === undefined) return false;
  const ledger = ledgerStatus("pothos-generated", chain?.nodes);
  return !!ledger && ledger.shape !== "passed"
    || output.fingerprint.status === "unavailable" && output.fingerprint.diagnostics.some(item => item.code === "SOURCE_MISSING");
}

/**
 * The rail follows the handoffs from left to right. Local output drift belongs to the outgoing
 * handoff, and matching inputs farther downstream cannot bypass an earlier divergence.
 */
export function railStatus(chain: GraphQLChain | undefined, linkId: LinkId): ChainStatus | undefined {
  const link = chain?.links.find(item => item.id === linkId);
  const node = chain?.nodes.find(item => item.id === ledgerNodes[linkId][1]);
  if (chain?.inspection?.status === "failed") return { label: "Check failed", shape: "failed", tone: "refuse" };
  // A completed independent check is the authority for approval. The ledger
  // tracks generation hashes, which can match before any decisions are reviewed.
  if (link && (!chain?.inspection || chain.inspection.status === "ready")) {
    if (link.id === "pothos-generated" && link.state.status === "out-of-date"
      && link.confidence.status !== "unavailable"
      && !(link.checks.documents.status === "failed" && link.checks.documents.diagnostics.some(item => item.code === "INVALID_DOCUMENT"))) return regenerationNeeded;
    return chainStatus(link);
  }
  // The inspection host can retain independently verified predecessors while
  // checking changed descendants.
  if (link?.confidence.status === "verified" && (node?.recordedOutput === undefined
    || chain?.inspection?.checkedAt && node.approvalRecorded && ledgerStatus(linkId, chain?.nodes)?.shape === "passed")) return chainStatus(link);
  const codegenDrift = linkId !== "prisma-pothos" && codegenNeedsRegeneration(chain);
  const needsRegeneration = linkId === "pothos-generated" && codegenDrift;
  if (link && node && node.recordedOutput === undefined) return needsRegeneration ? regenerationNeeded : chainStatus(link);
  const handoff = handoffStatus(linkId, chain?.nodes);
  if (!codegenDrift && (!handoff || handoff.label === "Not recorded")) return handoff;
  for (const upstream of linkOrder.slice(0, linkOrder.indexOf(linkId))) {
    const upstreamLink = chain?.links.find(item => item.id === upstream);
    const failed = chain?.inspection?.status === "ready" && upstreamLink?.confidence.status === "failed";
    if (failed || handoffStatus(upstream, chain?.nodes)?.shape !== "passed" || upstream === "pothos-generated" && codegenDrift) {
      return waitingForUpstream;
    }
  }
  if (needsRegeneration) return regenerationNeeded;
  if (handoff?.shape !== "passed") return handoff;
  const local = ledgerStatus(linkId, chain?.nodes);
  // The last stage has no outgoing edge on which to show its own unrecorded output.
  if (linkId === "generated-client" && local?.label === "Output changed") return local;
  if (local?.shape === "passed") return node?.approvalRecorded
    ? { label: "Saved approval", shape: "passed", tone: "accept" }
    : { label: "Hashes match", shape: "pending", tone: "quiet" };
  // A matching incoming hash alone cannot establish that this stage's own
  // authored or generated files still match the ledger.
  return local ?? { label: "Check required", shape: "attention", tone: "caution" };
}

/** Nothing in this stage calls for work: it is approved, or its recorded hashes still match. */
export function stageSettled(status: ChainStatus): boolean {
  return ["Approved", "Saved approval", "Hashes match"].includes(status.label);
}

export type ChainAvailability = "loading" | "available" | "failed";
/** The one standing a stage shows. The rail gate and the open card both read it, so they never disagree. */
export function stageStatus(chain: GraphQLChain | undefined, linkId: LinkId, { availability, checking, retained }: { readonly availability: ChainAvailability; readonly checking: boolean; readonly retained: boolean }): ChainStatus {
  if (availability === "loading") return { label: "Reading hashes…", shape: "checking", tone: "quiet" };
  if (availability === "failed") return { label: "Unknown", shape: "unknown", tone: "quiet" };
  if (!retained) return { label: "Checking…", shape: "checking", tone: "quiet" };
  const ledger = railStatus(chain, linkId);
  // Only a stage already verified here keeps its standing through a check; a saved approval is what that check verifies.
  if (checking && ledger?.label !== "Approved") return { label: "Checking…", shape: "checking", tone: "quiet" };
  return ledger ?? { label: "Unknown", shape: "unknown", tone: "quiet" };
}

/** Why a ledger standing reads as it does, for a card whose live check has not run since the last save or restart. */
export function standingExplanation(status: ChainStatus): string | undefined {
  switch (status.label) {
    case "Reading hashes…": return "Reading the saved fingerprints to compare this stage with its source.";
    case "Approved": return "The saved approval matches current independently checked source and its required predecessors.";
    case "Saved approval": return "A saved approval matches the recorded source hashes. Choose Check again to verify it on this installation.";
    case "Hashes match": return "Recorded input and output hashes match the current files. Choose Check again to verify the contract and find any outstanding reviews.";
    case "Review required": return "Review the current application behavior and record the required decisions after the checks pass.";
    case "Waiting for upstream": return "Complete the earlier stage before this stage can be approved.";
    case "Regeneration needed": return "Use Regenerate GraphQL to produce files from the current schema and operations.";
    case "Upstream changed": return "The stage before this one changed after this stage was recorded. Use Check again to see what needs updating.";
    case "Output changed": return "This stage's files changed after they were recorded. Use Check again to verify the changes.";
    case "Checking…": return "Studio is checking saved source. The results appear here when the check finishes.";
    case "Not recorded": return "No matching input or output hash has been recorded. Use Check again to inspect current evidence.";
    case "Check required": return "Choose Check again to verify the current saved contract.";
    default: return undefined;
  }
}

export function firstChainDetail(chain: GraphQLChain): LinkId {
  return chain.links.find(link => link.confidence.status === "failed")?.id
    ?? chain.links.find(link => link.confidence.status !== "verified")?.id
    ?? "prisma-pothos";
}

export function shortFingerprint(value: string): string {
  return value.length > 16 ? `${value.slice(0, 4)}…${value.slice(-4)}` : value;
}
