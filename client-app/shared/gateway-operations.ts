import type { DraftEdit } from "./api";

export type GatewayOperation = Extract<DraftEdit, { kind: "agentGateways" | "gatewayTools" | "gatewayDeploy" | "gatewayAuthorization" | "gatewayCognito" | "gatewayLambdaAuthorizer" | "removeGateway" | "removeGatewayRoute" }>;
export const isGatewayOperation = (kind: string): boolean => ["agentGateways", "gatewayTools", "gatewayDeploy", "gatewayAuthorization", "gatewayCognito", "gatewayLambdaAuthorizer", "removeGateway", "removeGatewayRoute"].includes(kind);
const apiGateway = /^gateway:(?:http|websocket)(?::[a-z][a-z0-9-]*)?$/;
const agentGateway = /^gateway:agentcore:[A-Za-z][A-Za-z0-9_-]*$/;
/** Bounded source intent. Runtime endpoints and IAM policies are derived, never supplied by the browser. */
export function readGatewayOperation(raw: unknown): GatewayOperation {
  const fail = (): never => { throw new Error("Choose a declared gateway operation with valid identifiers."); };
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return fail();
  const item = raw as Record<string, unknown>;
  if (typeof item.kind !== "string" || !isGatewayOperation(item.kind)) return fail();
  if (item.kind === "gatewayAuthorization") {
    if (Object.keys(item).length !== 3 || typeof item.gateway !== "string" || item.gateway.length > 300 || !apiGateway.test(item.gateway) || typeof item.enabled !== "boolean") return fail();
    return { kind: item.kind, gateway: item.gateway, enabled: item.enabled };
  }
  if (item.kind === "gatewayCognito" || item.kind === "gatewayLambdaAuthorizer") {
    if (Object.keys(item).length !== 3 || typeof item.gateway !== "string" || item.gateway.length > 300 || !apiGateway.test(item.gateway)) return fail();
    if (item.kind === "gatewayLambdaAuthorizer") {
      if (!item.gateway.startsWith("gateway:websocket") || typeof item.authorizer !== "string" || item.authorizer.length > 300 || !/^lambda:[a-z0-9]+(?:-[a-z0-9]+)*$/.test(item.authorizer)) return fail();
      return { kind: item.kind, gateway: item.gateway, authorizer: item.authorizer };
    }
    if (!item.gateway.startsWith("gateway:http") || !item.selection || typeof item.selection !== "object" || Array.isArray(item.selection) || Object.keys(item.selection).length !== 2) return fail();
    const { userPoolId, userPoolClientId } = item.selection as Record<string, unknown>;
    const resource = (value: unknown): value is string => typeof value === "string" && value.length <= 300 && /^resource:[^\s\0]+$/.test(value);
    if (!resource(userPoolId) || !resource(userPoolClientId)) return fail();
    return { kind: item.kind, gateway: item.gateway, selection: { userPoolId, userPoolClientId } };
  }
  if (item.kind === "removeGatewayRoute") {
    if (Object.keys(item).length !== 3 || typeof item.gateway !== "string" || item.gateway.length > 300 || !apiGateway.test(item.gateway)
      || typeof item.route !== "string" || item.route.length > 500 || !/^route:(?:http|ws):[^\s\0]+$/.test(item.route)) return fail();
    return { kind: item.kind, gateway: item.gateway, route: item.route };
  }
  const allowed = item.kind === "agentGateways" ? ["kind", "target", "gateways"] : item.kind === "gatewayTools" ? ["kind", "gateway", "tools"] : item.kind === "gatewayDeploy" ? ["kind", "gateway", "value"] : ["kind", "gateway"];
  if (Object.keys(item).some(key => !allowed.includes(key))) return fail();
  if (item.kind === "agentGateways" ? typeof item.target !== "string" || !/^agent:[A-Za-z][A-Za-z0-9_-]*$/.test(item.target)
    : typeof item.gateway !== "string" || item.gateway.length > 300 || !(agentGateway.test(item.gateway) || item.kind !== "gatewayTools" && apiGateway.test(item.gateway))) return fail();
  if (item.kind === "agentGateways" || item.kind === "gatewayTools") {
    const list = item[item.kind === "agentGateways" ? "gateways" : "tools"];
    if (!Array.isArray(list) || list.length > 50 || list.some(value => typeof value !== "string" || value.length > 200 || !/^[A-Za-z][A-Za-z0-9_-]*$/.test(value)) || new Set(list).size !== list.length) return fail();
  }
  if (item.kind === "gatewayDeploy") {
    const value = item.value;
    if (typeof value === "string") { if (!["both", "local-only", "cloud-only", "none", "inherit"].includes(value)) return fail(); }
    else {
      if (!value || typeof value !== "object" || Array.isArray(value) || Object.keys(value).length !== 1 || !("when" in value)) return fail();
      const when = (value as { when: unknown }).when;
      if (!when || typeof when !== "object" || Array.isArray(when) || Object.keys(when).some(key => !["resource", "equals"].includes(key))) return fail();
      const condition = when as { resource?: unknown; equals?: unknown };
      if (typeof condition.resource !== "string" || !/^resource:[A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)*$/.test(condition.resource) || typeof condition.equals !== "string" || !condition.equals.trim() || condition.equals.trim() !== condition.equals || condition.equals.length > 500 || /[\r\n\0]/.test(condition.equals)) return fail();
    }
  }
  return item as unknown as GatewayOperation;
}
