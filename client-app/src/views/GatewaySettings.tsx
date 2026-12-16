import { useId } from "react";
import { deployLanes } from "aws-studio/config";
import type { DeployValue } from "../../shared/api";
import { COGNITO_AUTHORIZER_FIELDS, cognitoAuthorizerOptions, webSocketAuthorizerOptions, type ModelApiGateway, type ModelGateway } from "../../shared/gateways";
import { deploymentSettingLabel } from "../deployment";
import {
  inspectorActionLinkClasses,
  inspectorHelpClasses,
  inspectorLabelClasses,
  inspectorRowActionsClasses,
  inspectorStackedFieldClasses,
  inspectorStackedSwitchFieldClasses,
} from "../inspector-ui";
import { titleOf } from "../lookup";
import { useStudio } from "../studio";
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
  const { draft, model, index, select, snapshot } = useStudio();
  const id = useId();
  const http = gateway.protocol === "http";
  const cognito = draft.gatewayCognito(gateway.id);
  const lambda = draft.gatewayLambdaAuthorizer(gateway.id);
  const reference = http ? cognito.userPoolId || model.cognitoAuthorizerResource : lambda;
  const facts = snapshot.source.editability[gateway.id];
  const label = http ? "Cognito authorizer" : "Lambda authorizer";
  const help = sourceOwned ? "Edit this authorizer setting in source." : !reference ? http
    ? "Configure a Cognito user pool and app client before enabling this authorizer."
    : "Declare a Lambda authorizer on this gateway’s $connect route to enable handshake authorization."
    : http ? "When off, this gateway serves public routes only."
      : "When on, the Lambda checks the $connect handshake. Turning it off allows unauthenticated handshakes.";
  const enabled = draft.gatewayAuthorization(gateway.id);
  const lambdas = http ? [] : webSocketAuthorizerOptions(snapshot, gateway);
  const lambdaSourceOwned = !["absent", "literal"].includes(facts?.authorizer?.kind ?? "");
  const lambdaHelp = lambdaSourceOwned ? "Use a literal $connect authorizer setting to edit it here."
    : "Only Lambdas declared as WebSocket authorizers in the same file as $connect are eligible.";
  return <div className="grid min-w-0 gap-3" data-slot="gateway-authorization-control">
    <div className={inspectorStackedSwitchFieldClasses}>
      <label className={inspectorLabelClasses} htmlFor={id}>{label}</label>
      <InspectorSwitch id={id} label={label} checked={enabled} disabled={disabled || sourceOwned || (!reference && !enabled)} describedBy={`${id}-help`} onChange={value => draft.setGatewayAuthorization(gateway.id, value)} />
      <p id={`${id}-help`} className={`${inspectorHelpClasses} col-span-full`}>{help}</p>
    </div>
    {http ? COGNITO_AUTHORIZER_FIELDS.map(field => {
      const options = cognitoAuthorizerOptions(snapshot, field);
      const value = cognito[field];
      const fieldSourceOwned = facts?.[field]?.kind !== "literal";
      return <div key={field} className={inspectorStackedFieldClasses}>
        <label className={inspectorLabelClasses} htmlFor={`${id}-${field}`}>{field === "userPoolId" ? "User pool" : "App client"}</label>
        <Select id={`${id}-${field}`} value={value} disabled={disabled || fieldSourceOwned || !options.length} onChange={event => draft.setGatewayCognito(gateway.id, { ...cognito, [field]: event.target.value })}>
          {options.some(item => item.id === value) ? null : <option value={value} disabled>{value ? titleOf(index, value) : "Choose a resource"}</option>}
          {options.map(item => <option key={item.id} value={item.id}>{item.path.join(".")}</option>)}
        </Select>
        {fieldSourceOwned ? <span className={inspectorHelpClasses}>Edit this reference in source.</span> : null}
      </div>;
    }) : <div className={inspectorStackedFieldClasses}>
      <label className={inspectorLabelClasses} htmlFor={`${id}-lambda`}>Authorizer Lambda</label>
      <Select id={`${id}-lambda`} value={lambda ?? ""} aria-describedby={`${id}-lambda-help`} disabled={disabled || lambdaSourceOwned || !lambdas.length} onChange={event => draft.setGatewayLambdaAuthorizer(gateway.id, event.target.value)}>
        {lambdas.some(item => item.ref === lambda) ? null : <option value={lambda ?? ""} disabled>{lambda ? titleOf(index, lambda) : "Choose a WebSocket authorizer"}</option>}
        {lambdas.map(item => <option key={item.ref} value={item.ref}>{item.id}</option>)}
      </Select>
      <span id={`${id}-lambda-help`} className={inspectorHelpClasses}>{lambdaHelp}</span>
    </div>}
    {reference ? (
      <div className={inspectorRowActionsClasses}>
        <button type="button" className={inspectorActionLinkClasses} onClick={() => select(reference)}>Inspect {titleOf(index, reference)}</button>
      </div>
    ) : null}
  </div>;
}

export function GatewaySettings({ gateway, disabled }: { readonly gateway: ModelGateway; readonly disabled: boolean }) {
  const { draftState, snapshot } = useStudio();
  const facts = snapshot.source.editability[gateway.id];
  const changes = draftState.entries.filter(entry => entry.kind === "gatewayConfiguration"
    && (entry.operation.kind === "gatewayDeploy" || entry.operation.kind === "gatewayAuthorization" || entry.operation.kind === "gatewayCognito" || entry.operation.kind === "gatewayLambdaAuthorizer") && entry.operation.gateway === gateway.id);
  return <InspectorDisclosure title="Settings" status={changes.some(entry => entry.error) ? "invalid" : changes.length ? "modified" : undefined}>
    <div className="grid min-w-0 gap-3">
      <GatewayDeploy gateway={gateway} disabled={disabled} sourceOwned={!!facts?.deploy && !["absent", "literal", "condition"].includes(facts.deploy.kind)} />
      {gateway.protocol !== "agentcore" ? <GatewayAuthorization gateway={gateway} disabled={disabled} sourceOwned={!!facts?.authorization && !["absent", "literal"].includes(facts.authorization.kind)} /> : null}
    </div>
  </InspectorDisclosure>;
}
