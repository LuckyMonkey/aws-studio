import { RotateCcw, Trash2 } from "lucide-react";
import { useId, useRef } from "react";
import { isDeveloperOwned } from "../../shared/framework-management";
import { gatewaysOf, type ModelApiGateway, type ModelGateway } from "../../shared/gateways";
import type { ModelRoute, ModelTarget } from "../../shared/model";
import { sourceEditBlocked } from "../editing-state";
import {
  inspectorHelpClasses,
  inspectorLabelClasses,
  inspectorNoteClasses,
  inspectorRelationListClasses,
  inspectorStackedFieldClasses,
} from "../inspector-ui";
import { titleOf } from "../lookup";
import { useStudio } from "../studio";
import { buttonClasses } from "../ui/Button";
import { cx } from "../ui/classes";
import { Select } from "../ui/FormControls";
import { iconButtonClasses } from "../ui/IconButton";
import { EntityIcon } from "./EntityIcon";
import { FormGroup, InspectorResourceRow } from "./InspectorUI";

const gatewayNames = { http: "HTTP", websocket: "WebSocket", agentcore: "AgentCore" } as const;
const gatewayProtocols: Partial<Record<ModelTarget["role"], ModelGateway["protocol"]>> = {
  http: "http", webSocket: "websocket", webSocketAuthorizer: "websocket", tool: "agentcore",
};

function routeLabel(route: ModelRoute): string {
  const methods = route.methods === "*" ? "ANY " : route.methods ? `${route.methods.join(", ")} ` : "";
  return `${methods}${route.browserPath ?? route.path}`;
}

export function LambdaGatewayBindings({ target }: { readonly target: ModelTarget }) {
  const { model, snapshot, index, live, draft, draftState, select } = useStudio();
  const pickerId = useId();
  const picker = useRef<HTMLSelectElement>(null);
  const role = target.role;
  const protocol = gatewayProtocols[role];
  if (!protocol) return null;

  const gateways = gatewaysOf(model).filter(gateway => gateway.protocol === protocol);
  const routes = model.routes.filter(route => route.target === target.ref);
  const blocked = sourceEditBlocked({ draftState, draft, model, live });
  const targetEditable = !!snapshot.source.entities[target.ref] && isDeveloperOwned(model, target.ref);
  const editableAssociation = protocol === "agentcore" || targetEditable;
  const models = Object.values(snapshot.models);
  const gatewayEditable = (gateway: ModelGateway) => !!gateway.origin && !!snapshot.source.entities[gateway.id]
    && models.every(graph => isDeveloperOwned(graph, gateway.id));
  const canEditTools = (gateway: ModelGateway) => {
    const fact = snapshot.source.editability[gateway.id]?.tools;
    return gatewayEditable(gateway) && (!fact || ["literal", "absent"].includes(fact.kind));
  };
  const removeOrRestore = (gateway: ModelApiGateway, route: ModelRoute, pending: boolean) => {
    draft.setGatewayRouteRemoval(gateway.id, route.id, !pending);
    picker.current?.focus();
  };
  const chooseGateway = (id: string) => {
    const gateway = gateways.find(item => item.id === id);
    if (!gateway) return;
    if (gateway.protocol === "agentcore") {
      draft.setGatewayTools(gateway.id, [...draft.gatewayTools(gateway.id), target.id]);
    } else {
      draft.requestNavigation(() => draft.beginCreation("route", {
        gateway: gateway.id,
        category: gateway.protocol === "http" ? "http" : "webSocket",
        existingTarget: target.ref,
        id: target.id,
      }));
    }
  };
  const options = gateways.filter(gateway => gateway.protocol === "agentcore"
    ? canEditTools(gateway) && !gateway.tools.includes(target.id) && !draft.gatewayTools(gateway.id).includes(target.id)
    : gatewayEditable(gateway));
  const rows = gateways.flatMap(gateway => {
    const name = titleOf(index, gateway.id);
    const gatewayLink = <button type="button" className={buttonClasses({ variant: "link" })} onClick={() => select(gateway.id)}>{name}</button>;
    const icon = <EntityIcon size={26} icon="gateway" />;
    if (gateway.protocol === "agentcore") {
      const tools = draft.gatewayTools(gateway.id);
      const attached = tools.includes(target.id);
      const original = gateway.tools.indexOf(target.id);
      if (!attached && original < 0) return [];
      const next = attached ? tools.filter(tool => tool !== target.id) : [...tools.slice(0, original), target.id, ...tools.slice(original)];
      return [<InspectorResourceRow key={gateway.id} data-slot="lambda-gateway-binding" icon={icon} title={gatewayLink}
        trailing={<button type="button" className={iconButtonClasses({ variant: "quiet", tone: attached ? "danger" : "default" })} disabled={blocked || !canEditTools(gateway)}
          aria-label={attached ? `Remove gateway ${name}` : `Undo removal of gateway ${name}`}
          onClick={() => { draft.setGatewayTools(gateway.id, next); picker.current?.focus(); }}>
          {attached ? <Trash2 size={14} aria-hidden /> : <RotateCcw size={14} aria-hidden />}
        </button>}>
        {attached ? original < 0 ? <span role="status">Attachment staged</span> : <span>Lambda tool</span> : <span role="status">Removal staged</span>}
      </InspectorResourceRow>];
    }
    if (role === "webSocketAuthorizer") {
      return gateway.authorizer === target.ref ? [<InspectorResourceRow key={gateway.id} data-slot="lambda-gateway-binding" icon={icon} title={gatewayLink}>
        <span>$connect authorizer{gateway.authorizationEnabled === false ? " · Off" : ""}</span>
      </InspectorResourceRow>] : [];
    }
    const bindings = routes.filter(route => gateway.routes.includes(route.id));
    if (!bindings.length) return [];
    return [<InspectorResourceRow key={gateway.id} data-slot="lambda-gateway-binding" icon={icon} title={gatewayLink}>
      <ul className={cx(inspectorRelationListClasses, "w-full")}>
        {bindings.map(route => {
          const pending = draftState.entries.some(entry => entry.kind === "gatewayConfiguration" && entry.operation.kind === "removeGatewayRoute"
            && entry.operation.gateway === gateway.id && entry.operation.route === route.id);
          const guarded = !!route.authorizer && gateway.authorizationEnabled !== false && gateway.routes.length > 1;
          const label = routeLabel(route);
          return <li key={route.id} className="flex min-w-0 items-center gap-2" data-slot="lambda-gateway-route">
            <div className="min-w-0 flex-1">
              <button type="button" className={cx(buttonClasses({ variant: "link" }), "font-mono text-meta")} onClick={() => select(route.id)}>{label}</button>
              {pending ? <span className="block" role="status">Removal staged</span> : null}
              {guarded ? <span className="block">Detach the other routes before the guarded $connect route.</span> : null}
            </div>
            {gatewayEditable(gateway) && isDeveloperOwned(model, route.id) ? (
              <button type="button" className={iconButtonClasses({ variant: "quiet", tone: pending ? "default" : "danger" })} disabled={blocked || guarded}
                aria-label={`${pending ? "Undo removal of" : "Remove route"} ${label} on ${name}`}
                onClick={() => removeOrRestore(gateway, route, pending)}>
                {pending ? <RotateCcw size={14} aria-hidden /> : <Trash2 size={14} aria-hidden />}
              </button>
            ) : null}
          </li>;
        })}
      </ul>
    </InspectorResourceRow>];
  });

  const label = gatewayNames[protocol];
  const article = protocol === "websocket" ? "a" : "an";
  return <FormGroup title={`${label} gateways`}>
    <div className="grid min-w-0 gap-3" data-slot="lambda-gateway-bindings">
      {rows.length ? <ul className={inspectorRelationListClasses}>{rows}</ul> : <p className={inspectorNoteClasses}>No gateways connected.</p>}
      {role !== "webSocketAuthorizer" ? <div className={inspectorStackedFieldClasses}>
        <label htmlFor={pickerId} className={inspectorLabelClasses}>Add gateway</label>
        <Select id={pickerId} ref={picker} value="" disabled={blocked || !editableAssociation || !options.length}
          onChange={event => chooseGateway(event.target.value)}>
          <option value="">{options.length ? `Select ${article} ${label} gateway…` : `No ${label} gateways available to add`}</option>
          {options.map(gateway => <option value={gateway.id} key={gateway.id}>{titleOf(index, gateway.id)}</option>)}
        </Select>
        {!gateways.length ? <span className={inspectorHelpClasses}>Create {article} {label} gateway with Add to application → API.</span> : null}
        {!editableAssociation ? <span className={inspectorHelpClasses}>This function’s configuration is source-owned.</span> : null}
        {protocol !== "agentcore" && gateways.length > 0 && !options.length ? <span className={inspectorHelpClasses}>Open a gateway to see its route editing options.</span> : null}
      </div> : null}
    </div>
  </FormGroup>;
}
