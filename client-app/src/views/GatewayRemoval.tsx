import type { ModelGateway } from "../../shared/gateways";
import { sourceEditBlocked } from "../editing-state";
import { useStudio } from "../studio";
import { ResourceRemoval } from "./ResourceRemoval";

export function GatewayRemoval({ gateway }: { readonly gateway: ModelGateway }) {
  const { draft, draftState, model, live } = useStudio();
  const disabled = sourceEditBlocked({ draftState, draft, model, live }) || draft.dirty;
  const pending = draftState.entries.some(entry => entry.kind === "gatewayConfiguration" && entry.operation.kind === "removeGateway" && entry.operation.gateway === gateway.id);
  return (
    <ResourceRemoval
      description="Apply removes the gateway and its connections from the project configuration."
      status={pending ? "modified" : undefined}
      disabled={disabled}
      onReview={() => {
        draft.removeGateway(gateway.id);
        void draft.review();
      }}
    />
  );
}
