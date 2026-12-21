import type { GraphQLChain } from "aws-studio/contract-chain/graphql-chain";
import type { ReviewDecisions } from "aws-studio/contract-chain/contract-proof";
import { buildContractCodingContext, contractDecisions, nextContractStage, readContractCodingContext, type ContractCodingContext, type ContractStage } from "../shared/contract-propagation";

/** Include downstream choices up front so Codegen and client validation can continue in the same workspace. */
export function prepareContractRun(chain: GraphQLChain): ContractCodingContext {
  const stage = nextContractStage(chain);
  if (!stage || chain.inspection?.status !== "ready" || chain.fingerprints !== "ready" || chain.record === "invalid") {
    throw new Error("Check the saved contract again before preparing propagation.");
  }
  const context = buildContractCodingContext(chain, stage);
  // The form captures one API and one client instruction. Bind each required
  // kind to the entire checked change set without repeating prose for each field.
  const current = contractDecisions(stage, context.affected, [], "grouped");
  const decisions = contractDecisions("client", context.affected, current, "grouped");
  return readContractCodingContext({ ...context, decisions });
}

/** Wait for the host's explicit check without starting another check at each poll. */
export async function refreshContractRun(load: (signal: AbortSignal, freshness?: "fresh") => Promise<GraphQLChain>, signal: AbortSignal, onProgress: (message: string) => void): Promise<ContractCodingContext> {
  let chain = await load(signal, "fresh");
  while (chain.inspection?.status !== "failed" && (chain.inspection?.status === "checking" || chain.fingerprints === "checking")) {
    onProgress(chain.inspection?.message ?? "Checking saved contract source…");
    await new Promise(resolve => setTimeout(resolve, 750));
    signal.throwIfAborted();
    chain = await load(signal);
  }
  signal.throwIfAborted();
  if (chain.inspection?.status === "ready" && !nextContractStage(chain)) throw new Error("The current contract is fully verified. You can discard this draft.");
  if (chain.inspection?.status === "failed") throw new Error(chain.inspection.message ?? "The contract check failed. Open GraphQL to see the diagnostics.");
  return prepareContractRun(chain);
}

/** One developer-authored instruction per scope, bound to every listed target and decision kind. */
export function withContractInstructions(context: ContractCodingContext, instructions: ReviewDecisions): ContractCodingContext | undefined {
  const decisions = context.decisions.map(item => {
    const note = item.kind === "selection" || item.kind === "cache" ? instructions.client : instructions.api;
    const value = note?.statement.trim(), evidence = note?.evidence.trim();
    return value && evidence ? { ...item, value, evidence, status: "established" as const } : item;
  });
  if (decisions.some(item => item.status !== "established")) return;
  return { ...context, decisions };
}

export const propagationPrompt = "Propagate the saved contract through the remaining stages using my reviewed instructions. Follow the installed typed-contract-propagation playbook. Keep unrelated behavior unchanged. Report any affected components, routes or hooks for developer review. For storage changes, identify any offline migration planning or migration-based tests needing attention. Leave generation, checks and approval to Studio.";

/** Plain-language starting points for the shared Coding composer. */
export const graphQLCodingDrafts: Readonly<Record<ContractStage | "full", { readonly label: string; readonly prompt: string }>> = {
  api: {
    label: "Draft Pothos task",
    prompt: "Compare the repository and Pothos GraphQL API with the saved Prisma contract. Follow node_modules/aws-studio/docs/playbooks/typed-contract-propagation.md to repair any drift and run the relevant repository and executable-schema checks. Preserve existing public fields, write behavior and authorization. Ask if a change requires a new exposure or behavior decision.",
  },
  codegen: {
    label: "Draft Codegen task",
    prompt: "Regenerate GraphQL outputs from the saved schema and authored operations using the repository's Codegen workflow. Check that the generated outputs match their source. If generation fails because of a schema or operation error, identify the authored source that needs attention.",
  },
  client: {
    label: "Draft client task",
    prompt: "Check authored client operations and TanStack Query options against the saved GraphQL API. Repair compatibility problems in the operations while preserving existing selections, query keys and mutation invalidation. Never edit components, routes or hooks; list each consumer that needs a change for the developer. Follow node_modules/aws-studio/docs/playbooks/typed-contract-propagation.md and run the relevant client and integration checks.",
  },
  full: {
    label: "Draft full contract task",
    prompt: "Check the contract from saved Prisma through repositories, the Pothos GraphQL API, generated documents and TanStack Query operations. Follow node_modules/aws-studio/docs/playbooks/typed-contract-propagation.md. Repair drift in dependency order and run the relevant checks. Never edit application components, routes or hooks; list each consumer that needs a change. Preserve existing exposure, authorization, write behavior, client selections and cache behavior. Ask about any new behavior decisions.",
  },
};
