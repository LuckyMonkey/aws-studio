import { isDeveloperOwned } from "./framework-management";
import type { Lanes, ModelRoute, ModelTarget, ModeModel, Snapshot } from "./model";

export interface ModelApiGateway {
  readonly id: `gateway:${"http" | "websocket"}` | `gateway:${"http" | "websocket"}:${string}`;
  readonly title: string;
  readonly protocol: "http" | "websocket";
  /** Source origin when the application declares the gateway. */
  readonly origin?: string;
  readonly lanes: Lanes;
  readonly routes: readonly string[];
  /** WebSocket $connect Lambda authorizer. */
  readonly authorizer?: string;
  /** HTTP API's Cognito user pool catalog resource. */
  readonly authorizerResource?: string;
  readonly authorizerClient?: string;
  /** Gateway validation state. An absent WebSocket authorizer has no toggle. */
  readonly authorizationEnabled?: boolean;
  readonly stackResource: string;
}

export interface ModelAgentCoreGateway {
  readonly id: `gateway:agentcore:${string}`;
  readonly title: string;
  readonly protocol: "agentcore";
  readonly key: string;
  readonly origin: string;
  readonly lanes: Lanes;
  readonly tools: readonly string[];
  readonly consumers: readonly string[];
  readonly constructId: string;
  readonly constructIdPinned: boolean;
}
export type ModelGateway = ModelApiGateway | ModelAgentCoreGateway;

export function apiGatewayId(protocol: ModelApiGateway["protocol"], key: string = protocol): ModelApiGateway["id"] {
  return protocol === key ? `gateway:${protocol}` : `gateway:${protocol}:${key}`;
}

export function apiGatewayStack(protocol: ModelApiGateway["protocol"], key: string = protocol): string {
  const name = protocol === "http" ? "HttpApiGatewayStack" : "WebSocketApiStack";
  return key === protocol ? name : `${name}-${key}`;
}

/** Real API Gateway resources; agent browser routes terminate at AgentCore. */
export function gatewayModels(routes: readonly ModelRoute[], targets: readonly ModelTarget[]): readonly ModelGateway[] {
  return (["http", "websocket"] as const).flatMap(protocol => {
    const selected = routes.filter(route => !route.gateway && (protocol === "http" ? route.kind === "http" || route.kind === "service" : route.kind === "webSocket"));
    if (protocol === "websocket" && !selected.length) return [];
    const handlers = selected.flatMap(route => targets.filter(target => target.ref === route.target));
    const local = handlers.some(target => target.lanes.local);
    const dev = protocol === "websocket" && handlers.some(target => target.lanes.dev);
    const prod = protocol === "http" || handlers.some(target => target.lanes.prod);
    return [{ id: `gateway:${protocol}` as const, title: protocol === "http" ? "HTTP API" : "WebSocket API", protocol,
      lanes: { deploy: "both" as const, origin: "derived" as const, local, cloud: prod || dev, dev, prod },
      routes: selected.map(route => route.id), authorizer: selected.find(route => route.path === "$connect")?.authorizer,
      stackResource: `framework-stack:${protocol === "http" ? "HttpApiGatewayStack" : "WebSocketApiStack"}` }];
  });
}
export const gatewaysOf = (model: ModeModel): readonly ModelGateway[] => model.gateways ?? (model.status === "error" && !model.stale ? [] : gatewayModels(model.routes, model.targets));

export const COGNITO_AUTHORIZER_FIELDS = ["userPoolId", "userPoolClientId"] as const;
export type CognitoAuthorizerField = typeof COGNITO_AUTHORIZER_FIELDS[number];
export type CognitoAuthorizerSelection = Readonly<Record<CognitoAuthorizerField, string>>;

export function cognitoAuthorizerOptions(snapshot: Pick<Snapshot, "models" | "source">, field: CognitoAuthorizerField) {
  const types = field === "userPoolId" ? ["aws-cognito:IUserPool", "aws-cognito:UserPool"] : ["aws-cognito:IUserPoolClient", "aws-cognito:UserPoolClient"];
  const capabilities = new Set((snapshot.source.permissionCapabilities ?? []).filter(item => !item.reason
    && item.canonicalTypes.some(type => types.includes(type))).map(item => item.resource));
  const { dev, prod } = snapshot.models;
  const available = new Set(prod.resources.filter(item => !item.absent).map(item => item.id));
  return dev.resources.filter(item => item.id.startsWith("resource:") && !item.absent && available.has(item.id) && capabilities.has(item.id));
}

export function webSocketConnect(model: ModeModel, gateway: ModelApiGateway) {
  return model.routes.find(route => route.path === "$connect" && gateway.routes.includes(route.id));
}

export function webSocketAuthorizerOptions(snapshot: Pick<Snapshot, "models" | "source">, gateway: ModelApiGateway) {
  const { dev, prod } = snapshot.models;
  const connect = webSocketConnect(dev, gateway);
  const file = connect && snapshot.source.entities[connect.id]?.value?.file;
  if (!file) return [];
  return dev.targets.filter(target => target.role === "webSocketAuthorizer"
    && snapshot.source.entities[target.ref]?.value?.file === file
    && prod.targets.some(other => other.ref === target.ref && other.role === target.role && other.origins[0] === target.origins[0])
    && [dev, prod].every(model => isDeveloperOwned(model, target.ref)));
}
