export const STACK_HOOK_PHASES = ["postCreate", "postModify", "preDelete"] as const;
export type StackHookPhase = typeof STACK_HOOK_PHASES[number];

export const STACK_HOOK_LABEL: Readonly<Record<StackHookPhase, string>> = {
  postCreate: "Post create",
  postModify: "Post modify",
  preDelete: "Pre delete",
};

export interface StackHookView {
  readonly id: string;
  readonly events: readonly StackHookPhase[];
}

export interface StackHookRunView {
  readonly operationId: string;
  readonly phase: StackHookPhase;
  readonly results: readonly { readonly id: string; readonly status: "succeeded" | "failed"; readonly problem?: string }[];
}
