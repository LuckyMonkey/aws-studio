import { useId } from "react";
import { deployLanes } from "aws-studio/config";
import type { DeployValue } from "../../shared/api";
import type { ModelApiGateway, ModelGateway } from "../../shared/gateways";
import { deploymentSettingLabel } from "../deployment";
import { inspectorHelpClasses, inspectorLabelClasses, inspectorStackedFieldClasses, inspectorSwitchFieldClasses } from "../inspector-ui";
import { titleOf } from "../lookup";
import { useStudio } from "../studio";
import { buttonClasses } from "../ui/Button";
import { Select, TextInput } from "../ui/FormControls";
import { InspectorDisclosure, InspectorSwitch } from "./InspectorUI";

const deployOptions = ["both", "local-only", "cloud-only", "none"] as const;

function GatewayDeploy({ gateway, disabled, sourceOwned }: { readonly gateway: ModelGateway; readonly disabled: boolean; readonly sourceOwned: boolean }) {
  const { draft, snapshot } = useStudio();
  const id = useId();
  const value = draft.gatewayDeploy(gateway.id);
  const condition = typeof value === "string" ? undefined : value.when;
  const inputs = snapshot.models.dev.resources.filter(input => input.kind === "input" && !input.absent && (input.fromEnv || input.authoredValue !== undefined) && snapshot.models.prod.resources.some(other => other.id === input.id && !other.absent));
  const input = inputs.find(item => item.id === condition?.resource);
  const stage = (next: DeployValue) => draft.setGatewayDeploy(gateway.id, next);
  const help = sourceOwned ? "Edit this deployment setting in source." : gateway.protocol === "agentcore"
    ? "Tools inherit the union of their gateways’ deployment scopes unless they have an explicit setting."
    : "A route can serve requests where both its gateway and its handler are enabled.";
  return <div className="grid min-w-0 gap-3" data-slot="gateway-deploy-control">
    <div className={inspectorStackedFieldClasses}>
      <label className={inspectorLabelClasses} htmlFor={id}>Deploy</label>
      <Select id={id} value={condition ? "conditional" : String(value)} aria-describedby={`${id}-help`} disabled={disabled || sourceOwned} onChange={event => {
        if (event.target.value === "conditional") {
          const first = inputs[0];
          if (first) stage({ when: { resource: first.id, equals: first.values?.[0] ?? "" } });
        } else stage(event.target.value as DeployValue);
      }}>
        {deployOptions.map(setting => <option key={setting} value={setting}>{deploymentSettingLabel(setting, deployLanes("agent", setting))}</option>)}
        <option value="conditional" disabled={!inputs.length}>Only when an input matches…</option>
      </Select>
      <span id={`${id}-help`} className={inspectorHelpClasses}>{help}</span>
    </div>
    {condition ? <>
      <div className={inspectorStackedFieldClasses}>
        <label className={inspectorLabelClasses} htmlFor={`${id}-input`}>Input parameter</label>
        <Select id={`${id}-input`} disabled={disabled || sourceOwned} value={condition.resource} onChange={event => {
          const next = inputs.find(item => item.id === event.target.value);
          if (next) stage({ when: { resource: next.id, equals: next.values?.[0] ?? "" } });
        }}>{inputs.map(item => <option key={item.id} value={item.id}>{item.path.join(".")}</option>)}</Select>
      </div>
      <div className={inspectorStackedFieldClasses}>
        <label className={inspectorLabelClasses} htmlFor={`${id}-equals`}>Equals</label>
        {input?.values ? <Select id={`${id}-equals`} disabled={disabled || sourceOwned} value={condition.equals} onChange={event => stage({ when: { ...condition, equals: event.target.value } })}>{input.values.map(value => <option key={value} value={value}>{value}</option>)}</Select>
          : <TextInput id={`${id}-equals`} disabled={disabled || sourceOwned} value={condition.equals} aria-invalid={!condition.equals.trim()} onChange={event => stage({ when: { ...condition, equals: event.target.value } })} />}
      </div>
    </> : null}
  </div>;
}

function GatewayAuthorization({ gateway, disabled, sourceOwned }: { readonly gateway: ModelApiGateway; readonly disabled: boolean; readonly sourceOwned: boolean }) {
  const { draft, model, index, select } = useStudio();
  const id = useId();
  const http = gateway.protocol === "http";
  const reference = http ? gateway.authorizerResource ?? model.cognitoAuthorizerResource : gateway.authorizer;
  const label = http ? "Cognito authorizer" : "Lambda authorizer";
  const help = sourceOwned ? "Edit this authorizer setting in source." : !reference ? http
    ? "Configure a Cognito user pool and app client before enabling this authorizer."
    : "Declare a Lambda authorizer on this gateway’s $connect route to enable handshake authorization."
    : http ? "When off, this gateway serves public routes only."
      : "When on, the Lambda checks the $connect handshake. Turning it off allows unauthenticated handshakes.";
  const enabled = draft.gatewayAuthorization(gateway.id);
  return <div className={inspectorSwitchFieldClasses} data-slot="gateway-authorization-control">
    <label className={inspectorLabelClasses} htmlFor={id}>{label}</label>
    <InspectorSwitch id={id} label={label} checked={enabled} disabled={disabled || sourceOwned || (!reference && !enabled)} describedBy={`${id}-help`} onChange={value => draft.setGatewayAuthorization(gateway.id, value)} />
    <p id={`${id}-help`} className={`${inspectorHelpClasses} col-span-full`}>{help}</p>
    {reference ? <button type="button" className={buttonClasses({ variant: "link", className: "col-span-full w-fit" })} onClick={() => select(reference)}>{titleOf(index, reference)}</button> : null}
  </div>;
}

export function GatewaySettings({ gateway, disabled }: { readonly gateway: ModelGateway; readonly disabled: boolean }) {
  const { draftState, snapshot } = useStudio();
  const facts = snapshot.source.editability[gateway.id];
  const changes = draftState.entries.filter(entry => entry.kind === "gatewayConfiguration"
    && (entry.operation.kind === "gatewayDeploy" || entry.operation.kind === "gatewayAuthorization") && entry.operation.gateway === gateway.id);
  return <InspectorDisclosure title="Settings" status={changes.some(entry => entry.error) ? "invalid" : changes.length ? "modified" : undefined}>
    <div className="grid min-w-0 gap-3">
      <GatewayDeploy gateway={gateway} disabled={disabled} sourceOwned={!!facts?.deploy && !["absent", "literal", "condition"].includes(facts.deploy.kind)} />
      {gateway.protocol !== "agentcore" ? <GatewayAuthorization gateway={gateway} disabled={disabled} sourceOwned={!!facts?.authorization && !["absent", "literal"].includes(facts.authorization.kind)} /> : null}
    </div>
  </InspectorDisclosure>;
}
