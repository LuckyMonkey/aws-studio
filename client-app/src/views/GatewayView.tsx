import { Plus, RotateCcw, Trash2 } from "lucide-react";
import { AgentCoreGatewayView } from "./AgentCoreGatewayView";
import {
  inspectorActionGroupClasses,
  inspectorHeaderClasses,
  inspectorNoteClasses,
  inspectorRelationListClasses,
} from "../inspector-ui";
import { sourceEditBlocked } from "../editing-state";
import { targetIcon } from "../icons";
import { titleOf } from "../lookup";
import { EntityIcon } from "./EntityIcon";
import { EntityName } from "./EntityName";
import { buttonClasses } from "../ui/Button";
import { cx } from "../ui/classes";
import { iconButtonClasses } from "../ui/IconButton";

import { isFrameworkManaged } from "../../shared/framework-management";
import type { ModelGateway } from "../../shared/gateways";
import { useStudio } from "../studio";
import { DeploymentOwnership, useGatewayEnvironments } from "./Deployment";
import { Description } from "./Description";
import { GatewayRemoval } from "./GatewayRemoval";
import { GatewaySettings } from "./GatewaySettings";
import { Tags } from "./Tags";
import { InspectorDisclosure, InspectorKind, InspectorResourceRow } from "./InspectorUI";
import { OwnershipStatus } from "./ResourceStatus";
import { Ownership } from "./Ownership";
import { ResourceLogs } from "./ResourceLogs";
import { StackExports } from "./StackExports";
import { Written } from "./Written";

export function GatewayView({ gateway }: { readonly gateway: ModelGateway }) {
  if (gateway.protocol === "agentcore") return <AgentCoreGatewayView gateway={gateway} />;
  return <ApiGatewayView gateway={gateway} />;
}

function ApiGatewayView({ gateway }: { readonly gateway: Exclude<ModelGateway, { protocol: "agentcore" }> }) {
  const { model, snapshot, index, select, draft, draftState, live } = useStudio();
  const routes = model.routes.filter((route) => gateway.routes.includes(route.id));
  const stack = model.resources.find((resource) => resource.id === gateway.stackResource);
  const handler = (ref: string) => model.targets.find((target) => target.ref === ref);
  const authorizer = gateway.authorizer ? handler(gateway.authorizer) : undefined;
  const cognito = gateway.authorizerResource;
  const source = snapshot.source.entities[gateway.id]?.key;
  const editable = !!gateway.origin;
  const pendingRemoval = draftState.entries.some(entry => entry.kind === "gatewayConfiguration" && entry.operation.kind === "removeGateway" && entry.operation.gateway === gateway.id);
  const disabled = sourceEditBlocked({ draftState, draft, model, live }) || pendingRemoval || (editable && (!source || isFrameworkManaged(model, gateway.id)));
  const authorizationEnabled = draft.gatewayAuthorization(gateway.id);
  const removed = new Set(draftState.entries.flatMap(entry =>
    entry.kind === "gatewayConfiguration" && entry.operation.kind === "removeGatewayRoute" && entry.operation.gateway === gateway.id ? [entry.operation.route] : [],
  ));
  const environments = useGatewayEnvironments(gateway);
  return (
    <>
      <header className={inspectorHeaderClasses}>
        <InspectorKind
          environments={{
            ...environments,
            note: editable ? undefined : "The framework manages this gateway. Configure Deploy on its handlers to control where they run.",
            details: editable ? undefined : <DeploymentOwnership owners={[...new Set(routes.map(route => route.target))].map(ref => ({
              id: ref, title: model.targets.find(target => target.ref === ref)?.title ?? ref,
            }))} />,
          }}
        >
          Amazon API Gateway
        </InspectorKind>
        <EntityName
          entity={gateway.id}
          fallback={gateway.title}
          icon="gateway"
        />
        <OwnershipStatus entity={gateway.id} />
        <Written
          placement="header"
          location={source ?? stack?.stackOutputs?.[0]?.source}
          label={source ? "Declared in" : "Defined in"}
        />
      </header>
      <Description entity={gateway.id} />
      <Tags entity={editable ? gateway.id : gateway.stackResource} />
      <Ownership entity={gateway.id} />
      <ResourceLogs selected={gateway.id} />
      <InspectorDisclosure title="Routes" count={routes.length - removed.size} status={removed.size ? "modified" : undefined}>
        {/* Like every resource row, a route is titled by the handler its artwork depicts; the
            path it answers is the metadata beneath and still opens the route. */}
        {routes.length ? <ul className={inspectorRelationListClasses} data-slot="relations">
          {routes.map((route) => {
            const target = handler(route.target);
            const pending = removed.has(route.id);
            const methods = route.methods === "*" ? "ANY " : route.methods ? `${route.methods.join(", ")} ` : "";
            const label = `${methods}${route.browserPath ?? route.path}`;
            const guarded = route.auth || (route.path === "$connect" && !!draft.gatewayLambdaAuthorizer(gateway.id));
            const access = editable && !authorizationEnabled && guarded
              ? gateway.protocol === "http" ? "Unavailable while the Cognito authorizer is off" : "Handshake authorizer off"
              : guarded ? "Authenticated" : "Public";
            return (
              <InspectorResourceRow
                key={route.id}
                data-slot="gateway-route"
                icon={<EntityIcon size={26} icon={target ? targetIcon(target) : "lambda"} />}
                title={
                  <button
                    className={buttonClasses({ variant: "link" })}
                    onClick={() => select(route.target)}
                  >
                    {target?.id ?? route.target}
                  </button>
                }
                trailing={editable && route.kind !== "service" ? (
                  <button
                    type="button"
                    className={iconButtonClasses({ variant: "quiet", tone: pending ? "default" : "danger" })}
                    disabled={disabled}
                    aria-label={`${pending ? "Undo removal of" : "Remove route"} ${label}`}
                    title={pending ? "Undo removal" : "Remove route"}
                    onClick={() => draft.setGatewayRouteRemoval(gateway.id, route.id, !pending)}
                  >
                    {pending ? <RotateCcw size={14} aria-hidden /> : <Trash2 size={14} aria-hidden />}
                  </button>
                ) : undefined}
              >
                <span>
                  <button
                    className={cx(buttonClasses({ variant: "link" }), "font-mono text-meta")}
                    onClick={() => select(route.id)}
                  >
                    {label}
                  </button>{" "}
                  · {access}
                </span>
                {pending ? <span role="status">Removal staged</span> : null}
              </InspectorResourceRow>
            );
          })}
        </ul> : <p className={inspectorNoteClasses}>No routes attached.</p>}
        <div className={cx(inspectorActionGroupClasses, "mt-3")}>
          <button
            type="button"
            className={buttonClasses({ variant: "quiet" })}
            disabled={disabled}
            onClick={() => draft.requestNavigation(() => editable ? draft.beginCreation("route", {
              gateway: gateway.id,
              category: gateway.protocol === "websocket" ? "webSocket" : "http",
            }) : draft.beginCreation("gateway", {
              id: gateway.protocol,
              protocol: gateway.protocol,
            }))}
          >
            <Plus size={16} aria-hidden /> {editable ? "Add route" : "Declare gateway"}
          </button>
          {editable ? null : <p className={inspectorNoteClasses}>Declare this gateway in the application to edit its routes.</p>}
        </div>
      </InspectorDisclosure>
      {editable ? <GatewaySettings gateway={gateway} disabled={disabled} /> : null}
      {!editable && cognito ? (
        <InspectorDisclosure title="Cognito authorizer">
          <ul className={inspectorRelationListClasses}>
            <InspectorResourceRow
              data-slot="gateway-cognito-authorizer"
              icon={<EntityIcon size={26} icon="userpool" />}
              title={<button className={buttonClasses({ variant: "link" })} onClick={() => select(cognito)}>{titleOf(index, cognito)}</button>}
            >
              <span>Checks tokens for authenticated routes on this gateway.</span>
            </InspectorResourceRow>
          </ul>
        </InspectorDisclosure>
      ) : null}
      {!editable && gateway.authorizer ? (
        <InspectorDisclosure title="Connection authorizer">
          <ul className={inspectorRelationListClasses}>
            <InspectorResourceRow
              data-slot="gateway-authorizer"
              icon={<EntityIcon size={26} icon={authorizer ? targetIcon(authorizer) : "lambda"} />}
              title={
                <button
                  className={buttonClasses({ variant: "link" })}
                  onClick={() => select(gateway.authorizer)}
                >
                  {authorizer?.id ?? gateway.authorizer}
                </button>
              }
            >
              <span>Guards the $connect handshake wherever these routes are enabled.</span>
            </InspectorResourceRow>
          </ul>
        </InspectorDisclosure>
      ) : null}
      {stack ? <StackExports stack={stack} /> : null}
      <GatewayRemoval gateway={gateway} />
    </>
  );
}
