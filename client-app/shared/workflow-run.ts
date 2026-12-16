export interface LocalWorkflowRunRequest {
  readonly mode: "dev";
  readonly revision: string;
  readonly target: string;
  readonly input: unknown;
}

export interface LocalWorkflowRunResult {
  readonly executionId: string;
}
