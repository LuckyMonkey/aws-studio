import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CUSTOM_RESOURCE_HOOK_FIELDS, CUSTOM_RESOURCE_OPERATIONS, CUSTOM_RESOURCE_OUTPUT_PREFIX, type CustomResourceEvent } from "aws-studio/config";
import type { DeploymentIdentity, ObservedStack } from "aws-studio/deploy";
import { runAws, type AwsTarget } from "./aws-cli";
import { writeDeploymentRecordAtomic } from "./deployment-artifact";
import type { AssemblyStackEntry } from "./deployment-review";
import type { StackFingerprint } from "./deployment-plan";

const HOOK_EVENTS = Object.values(CUSTOM_RESOURCE_HOOK_FIELDS);
export type StackHookPhase = (typeof HOOK_EVENTS)[number];

export interface StackHookSummary {
  readonly id: string;
  readonly events: readonly StackHookPhase[];
}

export interface StackHookDeclaration extends StackHookSummary {
  readonly stack: string;
  readonly output: string;
}

export interface StackHook extends StackHookDeclaration {
  readonly arn: string;
}

export interface StackHookResult {
  readonly id: string;
  readonly status: "succeeded" | "failed";
  readonly problem?: string;
}

export interface StackHookRun {
  readonly operationId: string;
  readonly phase: StackHookPhase;
  readonly results: readonly StackHookResult[];
}

export interface PendingStackHookCreate {
  readonly operationId: string;
  readonly stackIds: readonly string[];
  readonly deferred: readonly string[];
}

function pendingCreatePath(root: string, identity: DeploymentIdentity): string {
  const suffix = stackHookOperationId(identity, "postCreate", "pending").slice(0, 16);
  return join(root, ".cache", "deploy", `${identity.deployment}-stack-hook-${suffix}.json`);
}

/** The caller holds the deployment lock, so every deferred apply sees the same witness. */
export function pendingStackHookCreate(root: string, identity: DeploymentIdentity): PendingStackHookCreate | undefined {
  try {
    const value = JSON.parse(readFileSync(pendingCreatePath(root, identity), "utf8"));
    if (typeof value?.operationId === "string" && /^[a-f0-9]{64}$/.test(value.operationId)
      && Array.isArray(value.stackIds) && value.stackIds.every((id: unknown) => typeof id === "string")
      && Array.isArray(value.deferred) && value.deferred.every((name: unknown) => typeof name === "string")) return value;
    throw new Error("The deferred Custom Resource Lambda operation record is invalid.");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    return undefined;
  }
}

export function savePendingStackHookCreate(root: string, identity: DeploymentIdentity, witness?: PendingStackHookCreate): void {
  const file = pendingCreatePath(root, identity);
  if (witness) writeDeploymentRecordAtomic(file, witness);
  else rmSync(file, { force: true });
}

function declaration(stack: string, output: string | undefined, description: unknown): StackHookDeclaration | undefined {
  if (typeof description !== "string" || !description.startsWith(CUSTOM_RESOURCE_OUTPUT_PREFIX)) return undefined;
  const fail = () => new Error(`Invalid Custom Resource Lambda output in ${stack}.`);
  let value: { id?: unknown; events?: unknown } | null;
  try { value = JSON.parse(description.slice(CUSTOM_RESOURCE_OUTPUT_PREFIX.length)); }
  catch { throw fail(); }
  if (!output || typeof value?.id !== "string" || !value.id.trim() || typeof value.events !== "object" || !value.events || Array.isArray(value.events)) throw fail();
  const flags = Object.entries(value.events);
  if (!flags.length || flags.some(([event, enabled]) => !HOOK_EVENTS.includes(event as StackHookPhase) || enabled !== true)) throw fail();
  return { id: value.id, stack, output, events: HOOK_EVENTS.filter(event => flags.some(([key]) => event === key)) };
}

function unique<T extends StackHookDeclaration>(hooks: T[]): T[] {
  const ids = new Set<string>();
  for (const hook of hooks) {
    if (ids.has(hook.id)) throw new Error(`Multiple deployed outputs declare Custom Resource Lambda "${hook.id}".`);
    ids.add(hook.id);
  }
  return hooks.sort((a, b) => a.id.localeCompare(b.id));
}

export function assemblyStackHooks(stacks: readonly AssemblyStackEntry[]): StackHookDeclaration[] {
  return unique(stacks.flatMap(({ name, template }) =>
    Object.entries<{ Description?: unknown }>(template.Outputs ?? {}).flatMap(([key, output]) => {
      const hook = declaration(name, key, output.Description);
      return hook ? [hook] : [];
    })));
}

export function deployedStackHooks(stacks: readonly ObservedStack[], identity: DeploymentIdentity): StackHook[] {
  return unique(stacks.flatMap(stack => (stack.Outputs ?? []).flatMap(output => {
    const hook = declaration(stack.StackName ?? "a deployed stack", output.OutputKey, output.Description);
    if (!hook) return [];
    const arn = output.OutputValue;
    const match = /^arn:aws(?:-[a-z0-9-]+)?:lambda:([a-z0-9-]+):(\d{12}):function:[A-Za-z0-9_-]+(?::[A-Za-z0-9_$-]+)?$/.exec(arn ?? "");
    if (!arn || match?.[1] !== identity.region || match?.[2] !== identity.account) {
      throw new Error(`Custom Resource Lambda "${hook.id}" in ${hook.stack} has no invocation ARN in ${identity.account}/${identity.region}.`);
    }
    return [{ ...hook, arn }];
  })));
}

export function stackHookSummaries(hooks: readonly StackHookDeclaration[], phases: readonly StackHookPhase[]): StackHookSummary[] {
  return hooks.flatMap(({ id, events }) => {
    const enabled = events.filter(event => phases.includes(event));
    return enabled.length ? [{ id, events: enabled }] : [];
  });
}

export function hookPhase(phase: StackHookPhase, hooks: readonly StackHook[], reviewed: readonly StackHookDeclaration[]): StackHook[] {
  const configured = reviewed.filter(hook => hook.events.includes(phase));
  return configured.map(hook => {
    const deployed = hooks.find(candidate => candidate.stack === hook.stack && candidate.output === hook.output);
    if (deployed?.id !== hook.id || deployed.events.join() !== hook.events.join()) {
      throw new Error(`Custom Resource Lambda "${hook.id}" differs from the reviewed output in ${hook.stack}.`);
    }
    return deployed;
  });
}

export function stacksChanged(before: ReadonlyMap<string, StackFingerprint>, after: ReadonlyMap<string, StackFingerprint>): boolean {
  return [...after].some(([name, current]) => {
    if (!current.exists) return false;
    const prior = before.get(name);
    return !prior?.exists || prior.stackId !== current.stackId || prior.updated !== current.updated || prior.status !== current.status;
  });
}

export function stackHookOperationId(identity: DeploymentIdentity, phase: StackHookPhase, evidence: unknown): string {
  return createHash("sha256").update(JSON.stringify([identity.deployment, identity.mode, identity.account, identity.region, phase, evidence])).digest("hex");
}

export async function runStackHooks(
  aws: AwsTarget,
  identity: DeploymentIdentity,
  hooks: readonly StackHook[],
  phase: StackHookPhase,
  operationId: string,
  options: {
    readonly previous?: readonly StackHookResult[];
    readonly beforeInvoke?: (id: string) => void;
    readonly onProgress?: (run: StackHookRun) => void;
  } = {},
): Promise<StackHookRun> {
  const operation = CUSTOM_RESOURCE_OPERATIONS.find(operation => CUSTOM_RESOURCE_HOOK_FIELDS[operation] === phase)!;
  const event: CustomResourceEvent = {
    operation, mode: "prod", operationId,
    deployment: { name: identity.deployment, account: identity.account, region: identity.region },
  };
  const results = new Map((options.previous ?? []).filter(item => item.status === "succeeded").map(item => [item.id, item]));
  const current = (): StackHookRun => ({
    phase, operationId,
    results: hooks.flatMap(hook => { const result = results.get(hook.id); return result ? [result] : []; }),
  });
  if (!hooks.length) return current();
  const directory = mkdtempSync(join(tmpdir(), "aws-studio-stack-hooks-"));
  const controller = new AbortController();
  const stop = () => controller.abort(new Error("Custom Resource Lambda execution was interrupted."));
  process.on("SIGINT", stop);
  process.on("SIGTERM", stop);
  try {
    for (const hook of hooks) {
      controller.signal.throwIfAborted();
      options.beforeInvoke?.(hook.id);
      if (results.has(hook.id)) continue;
      options.onProgress?.(current());
      try {
        const response = await runAws([
          "lambda", "invoke", "--function-name", hook.arn, "--invocation-type", "RequestResponse",
          "--cli-binary-format", "raw-in-base64-out", "--cli-connect-timeout", "10", "--cli-read-timeout", "910",
          "--payload", JSON.stringify(event), join(directory, "response.json"),
        ], aws, { singleAttempt: true, signal: controller.signal });
        if (response.StatusCode !== 200 || response.FunctionError) {
          throw new Error("Lambda reported an error. Inspect its CloudWatch logs.");
        }
        results.set(hook.id, { id: hook.id, status: "succeeded" });
        console.log(`✔ Custom Resource Lambda ${hook.id} completed ${phase}.`);
      } catch (error) {
        controller.signal.throwIfAborted();
        const problem = error instanceof Error ? error.message : "Lambda invocation failed.";
        results.set(hook.id, { id: hook.id, status: "failed", problem });
        console.error(`Custom Resource Lambda ${hook.id} failed ${phase}. ${problem}`);
      }
      options.onProgress?.(current());
    }
    return current();
  } finally {
    process.off("SIGINT", stop);
    process.off("SIGTERM", stop);
    rmSync(directory, { recursive: true, force: true });
  }
}
