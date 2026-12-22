import { existsSync, realpathSync } from "node:fs";
import path from "node:path";
import { connectionEnvironment, createAwsExecutionSnapshot } from "aws-studio/cli/aws-connections";
import { stackLocation } from "aws-studio/deploy";
import { repositoryTargets } from "aws-studio/deploy/node";
import { identityAlive } from "aws-studio/source/identity";
import type { OperationRecord } from "../../shared/operations";
import { Tools, type Runner } from "../deploy/process";
import { OperationStore } from "./store";
import { scopedTeardownReceipt } from "./teardown-outcome";

interface Destination {
  readonly profile: string;
  readonly deployment: string;
  readonly account: string;
  readonly region: string;
}

/** A failed final read can leave a fully deleted deployment holding the checkout.
 * Only the final stack may be pending. A missing stack or a name lookup is never proof. */
function candidate(root: string, state: string, record: OperationRecord, destination: Destination) {
  const { intent, view } = record;
  const { deployment, profile, region, account } = destination;
  const request = intent.request.params;
  if (intent.workspace !== root || view.kind !== "destroy" || view.status !== "failed" || view.execution !== "finished"
    || view.outcome !== "uncertain" || !Number.isSafeInteger(view.exitCode) || (view.exitCode ?? 0) <= 0 || view.cancelRequested || !view.endedAt
    || view.deployment !== deployment || view.params.deployment !== deployment || view.params.profile !== profile
    || request.profile !== profile || intent.view.params.profile !== profile || request.confirm !== deployment
    || request.region !== region || intent.consumptionKey !== `destroy:${request.review}`) return;
  const target = repositoryTargets(root).find(entry => entry.name === deployment);
  if (!target?.stage || !target.appId || target.mode !== request.mode || view.params.mode !== target.mode
    || (target.account && target.account !== account) || (target.region && target.region !== region)
    || existsSync(path.join(root, ".cache/deploy", deployment + ".lock"))) return;
  const expectedLocks = [`deployment:${deployment}`, ...(target.mode === "dev" ? ["local"] : []), "workspace-tooling"];
  if (intent.locks.length !== expectedLocks.length || !expectedLocks.every(lock => intent.locks.includes(lock))) return;
  const evidence = scopedTeardownReceipt(state, intent);
  if (!evidence) return;
  const { receipt, review } = evidence;
  const { scope } = review;
  if (scope?.root !== root || scope.profile !== profile || scope.appId !== target.appId || scope.stage !== target.stage
    || review.account !== account || review.region !== region || review.blockers.length
    || receipt.state !== "failed" || !receipt.pending || !Array.isArray(receipt.completed)
    || receipt.completed.length !== review.stacks.length - 1 || receipt.pending !== review.stacks.at(-1)?.id
    || !(Date.parse(view.startedAt) <= Date.parse(receipt.updatedAt) && Date.parse(receipt.updatedAt) <= Date.parse(view.endedAt))) return;
  const hooks = receipt.stackHookRun;
  if (hooks && (hooks.phase !== "preDelete" || hooks.results.some(result => result.status !== "succeeded"))) return;
  if (review.stackHooks?.some(hook => !hooks?.results.some(result => result.id === hook.id && result.status === "succeeded"))) return;
  const ids = new Set<string>();
  for (const [index, stack] of review.stacks.entries()) {
    const location = stackLocation(stack.id);
    if (!location || location.account !== account || location.region !== region || ids.has(stack.id)
      || !/^[a-zA-Z][a-zA-Z0-9-]*$/.test(stack.name) || stack.id.split("/")[1] !== stack.name
      || !/^arn:[^:]+:cloudformation:[^:]+:\d{12}:stack\/[^/]+\/[a-zA-Z0-9-]+$/.test(stack.id)
      || index < receipt.completed.length && stack.id !== receipt.completed[index]) return;
    ids.add(stack.id);
  }
  return evidence;
}

/** Read-only AWS verification. No CLI teardown, retries of writes or reissued approvals.
 * AWS calls are outside the storage transaction. Recheck the bound evidence at commit. */
export async function reconcileFinishedTeardown(root: string, state: string, id: string, destination: Destination,
  env: NodeJS.ProcessEnv, run: Runner): Promise<boolean> {
  const directory = path.join(state, "operations");
  let store: OperationStore | undefined;
  try {
    if (!existsSync(path.join(directory, "operations.sqlite")) || realpathSync(root) !== root) return false;
    store = new OperationStore(directory);
    const record = store.get(id);
    if (!record?.owner || identityAlive(record.owner) !== false) return false;
    const evidence = candidate(root, state, record, destination);
    if (!evidence) return false;
    const { profile, account, region } = destination;
    const tools = new Tools(root, env);
    const snapshot = createAwsExecutionSnapshot(env);
    try {
      const environment = connectionEnvironment(snapshot.environment, profile, { region });
      const read = async (args: string[]) => {
        const result = await run(tools.aws([...args, "--output", "json", "--profile", profile, "--region", region], environment), { timeoutMs: 30_000 });
        return result.code === 0 ? JSON.parse(result.stdout) : undefined;
      };
      const caller = await read(["sts", "get-caller-identity"]);
      if (caller?.Account !== account || !caller.Arn) return false;
      for (const { id, name } of evidence.review.stacks) {
        const response = await read(["cloudformation", "describe-stacks", "--stack-name", id, "--no-paginate",
          "--query", "{Stacks:Stacks[].{StackId:StackId,StackName:StackName,StackStatus:StackStatus}}"]);
        const stack = response?.Stacks?.[0];
        if (response?.Stacks?.length !== 1 || stack?.StackId !== id || stack.StackName !== name || stack.StackStatus !== "DELETE_COMPLETE") return false;
      }
    } finally { snapshot.dispose(); }
    return store.confirmFinishedTeardown(record, evidence.review.stacks.length,
      () => JSON.stringify(candidate(root, state, record, destination)) === JSON.stringify(evidence));
  } catch {
    // A missing credential, inconclusive read or changed evidence keeps the job uncertain.
    return false;
  } finally { store?.close(); }
}
