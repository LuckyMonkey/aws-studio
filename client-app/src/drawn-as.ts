import type { ModeModel } from "../shared/model";
import { gatewaysOf } from "../shared/gateways";
import { managedDatabaseTopology } from "../shared/managed-database";
import { inputGroupOf } from "./input-groups";

/** The one mapping shared by layout, links, selection, search and filtering. */
export function drawnAs(model: ModeModel): Readonly<Record<string, string>> {
  const representatives: Record<string, string> = {};
  for (const gateway of gatewaysOf(model)) {
    if (gateway.protocol === "agentcore") continue;
    if (gateway.stackResource) representatives[gateway.stackResource] = gateway.id;
    for (const route of gateway.routes) representatives[route] = gateway.id;
    if (gateway.id === `gateway:${gateway.protocol}`) {
      for (const resource of model.resources) if (resource.stackClass === (gateway.protocol === "http" ? "HttpApiGatewayStack" : "WebSocketApiStack")) representatives[resource.id] = gateway.id;
    }
  }
  for (const route of model.routes) if (route.kind === "agent") representatives[route.id] = route.target;
  // A catalog group is one building: its inputs, secrets and nested groups stand in it, as fields stand in a stack.
  const resources = new Map(model.resources.map((resource) => [resource.id, resource]));
  for (const resource of model.resources) {
    if (resource.deploymentFiles) for (const file of Object.values(resource.deploymentFiles)) representatives[file] = resource.id;
    const group = inputGroupOf(resource, resources);
    if (group) representatives[resource.id] = group.id;
  }
  const database = managedDatabaseTopology(model);
  if (database?.collapseStack && database.stack && database.stackSelection) {
    representatives[database.stack.id] = database.id;
    representatives[database.stackSelection] = database.id;
  }
  for (const resource of model.resources) if (resource.kind === "member" && resource.parent && !(resource.networkId && resource.networkPlacement)) representatives[resource.id] = representatives[resource.parent] ?? resource.parent;
  if (database) {
    representatives[database.declaration.resource] = database.id;
    if (database.local) representatives[database.local.id] = database.id;
  }
  return representatives;
}
