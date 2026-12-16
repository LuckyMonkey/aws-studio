import type { CustomResourceOperation } from "aws-studio/config";
import type { ModeModel } from "./model";

export interface CustomResourceRunRequest {
  readonly mode: "dev";
  readonly operation: CustomResourceOperation;
  readonly revision: string;
  /** Omit for the legacy default order. Otherwise send one target or the ordered local inventory. */
  readonly targets?: readonly string[];
}

export interface CustomResourceRunResult {
  readonly operation: CustomResourceOperation;
  readonly operationId: string;
  readonly results: readonly {
    readonly target: string;
    readonly status: "succeeded" | "failed" | "cancelled";
  }[];
}

export function localCustomResourceTargets(model: Pick<ModeModel, "targets">): readonly string[] {
  return model.targets.filter(target => target.role === "customResource" && target.lanes.local).map(target => target.ref).sort();
}
