import path from "node:path";
import ts from "typescript";
import { locateConfigSource } from "aws-studio/source-index";
import { readGatewayOperation, type GatewayOperation } from "../../shared/gateway-operations";
import type { StudioState } from "../snapshot";
import { SourceFiles, entryValue, findEntry } from "../source";
import { declarationObject, findProperty, hasComments, parse, propertyAt, unwrap } from "../source/syntax";
import { cognitoReference, webSocketAuthorizerEditability } from "../source/gateway-authorizers";
import { parseOrigin } from "../model/origin";
import { assertWritable, toRelative } from "../files";
import { insertExpression } from "../resources-source";
import { removeProperty } from "./splice";
import { pruneImports, removeElement } from "./source-cleanup";
import { planDeploy } from "./deploy";
import { EditError } from "aws-studio/source/io";
import { isDeveloperOwned } from "../../shared/framework-management";
import { COGNITO_AUTHORIZER_FIELDS, cognitoAuthorizerOptions, gatewaysOf, webSocketAuthorizerOptions, webSocketConnect, type ModelApiGateway } from "../../shared/gateways";
import { objectCall } from "./creation";
import { resourceAlias, addResourceImport } from "./resource-alias";

export function attachGatewayTool(root: string, state: StudioState, gateway: string, tool: string, overrides: Map<string, string>): void {
  const { dev, prod } = state.snapshot.models;
  const current = dev.gateways?.find(item => item.id === gateway);
  const other = prod.gateways?.find(item => item.id === gateway);
  if (!current || current.protocol !== "agentcore") throw new EditError(422, "Select an explicit AgentCore gateway.");
  if (other?.protocol !== "agentcore" || current.origin !== other.origin || JSON.stringify(current.tools) !== JSON.stringify(other.tools)) {
    throw new EditError(422, "The selected AgentCore gateway must use one literal tool list in both modes.");
  }
  writeGatewayOperation(root, state, { kind: "gatewayTools", gateway, tools: [...current.tools, tool] }, overrides, tool);
}

function removeGatewayRoute(root: string, state: StudioState, edit: Extract<GatewayOperation, { kind: "removeGatewayRoute" }>, overrides: Map<string, string>): void {
  const models = Object.values(state.snapshot.models);
  const routes = models.map(model => {
    const gateway = gatewaysOf(model).find(gateway => gateway.id === edit.gateway);
    if (!gateway || gateway.protocol === "agentcore" || !gateway.origin || !isDeveloperOwned(model, gateway.id) || !gateway.routes.includes(edit.route)) {
      throw new EditError(422, "Choose a route on an application-owned gateway declared in both modes.");
    }
    const route = model.routes.find(route => route.id === edit.route);
    if (!route || !["http", "webSocket"].includes(route.kind) || !isDeveloperOwned(model, route.id)) {
      throw new EditError(422, "Choose a developer-owned Lambda route.");
    }
    if (route.authorizer && gateway.authorizationEnabled !== false && gateway.routes.length > 1) {
      throw new EditError(422, "Detach the other routes before removing the $connect authorizer binding.");
    }
    return route;
  });
  const origin = routes[0]?.origin;
  if (!origin || routes.some(route => route.origin !== origin)) throw new EditError(422, "This route has different source declarations between modes.");
  detachRoute(root, origin, overrides);
}

function declarationSite(root: string, origin: string, overrides: Map<string, string>) {
  const parsed = parseOrigin(origin);
  const files = new SourceFiles(overrides);
  const located = locateConfigSource(path.join(root, "framework.config.ts"), { repositoryRoot: root, host: files.host() });
  const entry = parsed && findEntry(located, parsed);
  const expression = entry && entryValue(files, entry);
  const declaration = parsed && expression && declarationObject(expression, parsed.section, parsed.chain);
  if (!entry || !expression || !declaration || "unsupported" in declaration) throw new EditError(422, `Locate the literal declaration for ${origin} in source before editing it.`);
  const file = assertWritable(root, toRelative(root, entry.file));
  const source = files.get(file);
  const text = files.text(file);
  return { file, source, text, expression, object: declaration.object, located };
}

function planCognitoAuthorizer(root: string, state: StudioState, gateways: readonly ModelApiGateway[], edit: Extract<GatewayOperation, { kind: "gatewayCognito" }>, overrides: Map<string, string>): void {
  if (gateways.some(gateway => gateway.protocol !== "http")) throw new EditError(422, "Choose an HTTP gateway.");
  const fields = COGNITO_AUTHORIZER_FIELDS.filter(field => {
    const current = gateways.map(gateway => field === "userPoolId" ? gateway.authorizerResource : gateway.authorizerClient);
    if (current.some(resource => resource !== current[0])) throw new EditError(422, "The Cognito authorizer uses different references in development and production. Edit it in source.");
    return current[0] !== edit.selection[field];
  });
  for (const field of fields) {
    const resource = cognitoAuthorizerOptions(state.snapshot, field).find(item => item.id === edit.selection[field]);
    if (!resource) throw new EditError(422, "Choose a declared Cognito user pool and app client available in both modes.");
    const { file, source, text, object, located } = declarationSite(root, gateways[0]!.origin!, overrides);
    const reference = cognitoReference(object, field);
    if (!reference) throw new EditError(422, "Edit the computed or commented Cognito reference in source.");
    const { alias, imported } = resourceAlias(root, file, source, text, "stacks", located);
    const expression = `${alias}${resource.path.map(part => /^[A-Za-z_$][\w$]*$/.test(part) ? `.${part}` : `[${JSON.stringify(part)}]`).join("")}.${field}`;
    const next = text.slice(0, reference.getStart(source)) + expression + text.slice(reference.end);
    overrides.set(file, imported ? next : addResourceImport(root, file, next, alias, "stacks", located));
  }
}

function planLambdaAuthorizer(root: string, state: StudioState, gateways: readonly ModelApiGateway[], edit: Extract<GatewayOperation, { kind: "gatewayLambdaAuthorizer" }>, overrides: Map<string, string>): void {
  const [gateway] = gateways;
  if (!gateway || gateways.some(item => item.protocol !== "websocket" || item.authorizer !== gateway.authorizer)) {
    throw new EditError(422, "Choose a WebSocket gateway with one authorizer configuration in both modes.");
  }
  if (gateway.authorizer === edit.authorizer) return;
  const models = Object.values(state.snapshot.models);
  const connects = models.map((model, index) => webSocketConnect(model, gateways[index]!));
  const connect = connects[0];
  if (!connect || connects.some((item, index) => item?.origin !== connect.origin || !isDeveloperOwned(models[index]!, item.id))) {
    throw new EditError(422, "Declare one developer-owned $connect route in both modes before choosing an authorizer.");
  }
  const target = webSocketAuthorizerOptions(state.snapshot, gateway).find(item => item.ref === edit.authorizer);
  if (!target) throw new EditError(422, "Choose a developer-owned WebSocket authorizer declared in the same source file as $connect.");
  const candidate = declarationSite(root, target.origins[0]!.replace(/\.authorizer$/, ""), overrides);
  const selected = propertyAt(candidate.object, ["authorizer"]).property?.initializer;
  const site = declarationSite(root, connect.origin, overrides);
  const { file, source, text, object } = site;
  const section = site.expression.parent.parent;
  const position = propertyAt(object, ["authorizer"]);
  if (file !== candidate.file || !selected || webSocketAuthorizerEditability(candidate.object).kind !== "literal"
    || !ts.isPropertyAssignment(site.expression.parent) || !ts.isObjectLiteralExpression(section)
    || !["absent", "literal"].includes(webSocketAuthorizerEditability(object).kind)) {
    throw new EditError(422, "Use literal $connect and authorizer declarations in the same source file.");
  }
  const next = selected.getText(candidate.source);
  const previous = position.property?.initializer;
  if (!previous) {
    overrides.set(file, insertExpression(text, source, object, ["authorizer"], next));
    return;
  }
  const prior = models.map(model => model.targets.find(item => item.ref === gateway.authorizer));
  if (prior.some((item, index) => !item || !isDeveloperOwned(models[index]!, item.ref))) throw new EditError(422, "The current authorizer's declaration is protected.");
  let updated = text;
  if (prior.some(item => item?.origins.length === 1)) {
    // A detached binding keeps the previous Lambda and its settings available for reselection.
    if (section.properties.some(ts.isSpreadAssignment)) throw new EditError(422, "Use a literal WebSocket section before moving the previous authorizer to a detached binding.");
    const keys = new Set(site.located.sections.webSocket.map(entry => entry.key));
    const base = `detached-${prior[0]!.id}`;
    let key = base;
    for (let suffix = 2; keys.has(key); suffix++) key = `${base}-${suffix}`;
    const copy = parse(file, `const entry = ${object.getText(source)};`);
    const declaration = (copy.statements[0] as ts.VariableStatement).declarationList.declarations[0]!;
    const copyObject = declaration.initializer as ts.ObjectLiteralExpression;
    const route = propertyAt(copyObject, ["route"]);
    if (route.editability.kind !== "absent" && (route.editability.kind !== "literal" || !route.property || hasComments(route.property.initializer.getText(copy)))) {
      throw new EditError(422, "Use a literal $connect route before replacing its authorizer.");
    }
    const detached = route.property
      ? copy.text.slice(declaration.initializer!.getStart(copy), route.property.initializer.getStart(copy)) + "false" + copy.text.slice(route.property.initializer.end, copyObject.end)
      : insertExpression(copy.text, copy, copyObject, ["route"], "false").slice("const entry = ".length, -1);
    updated = insertExpression(text, source, section, [key], detached);
  } else if (hasComments(previous.getText(source))) {
    throw new EditError(422, "This authorizer contains authored comments. Change the attachment in source to preserve them.");
  }
  overrides.set(file, updated.slice(0, previous.getStart(source)) + next + updated.slice(previous.end));
}

function detachRoute(root: string, origin: string, overrides: Map<string, string>): void {
  const site = declarationSite(root, origin, overrides);
  writeSwitch(site, "route", false, overrides, true);
  removeLiteralProperty(root, origin, ["gateway"], overrides);
}

function writeSwitch(site: ReturnType<typeof declarationSite>, key: string, value: boolean, overrides: Map<string, string>, route = false): void {
  const { file, source, text, object } = site;
  const position = propertyAt(object, [key]);
  const original = position.property?.initializer;
  if (position.editability.kind === "absent") {
    overrides.set(file, insertExpression(text, source, object, [key], String(value)));
    return;
  }
  const literal = original && unwrap(original);
  if (!original || !literal || hasComments(original.getText(source))
    || !(literal.kind === ts.SyntaxKind.TrueKeyword || literal.kind === ts.SyntaxKind.FalseKeyword || route && ts.isStringLiteralLike(literal))) {
    throw new EditError(422, `The ${key} setting is computed or commented. Edit it in source.`);
  }
  overrides.set(file, text.slice(0, original.getStart(source)) + String(value) + text.slice(original.end));
}

function removeLiteralProperty(root: string, origin: string, keys: string[], overrides: Map<string, string>): void {
  const { file, source, text, object } = declarationSite(root, origin, overrides);
  const position = propertyAt(object, keys);
  if (position.editability.kind === "absent") return;
  if (!position.property || position.editability.kind !== "literal") {
    throw new EditError(422, `The ${keys.join(".")} setting is computed. Edit it in source.`);
  }
  overrides.set(file, removeProperty(text, source, position.container, position.property));
}

function detachAgentGateway(root: string, origin: string, gateway: string, overrides: Map<string, string>): void {
  const { file, source, text, object } = declarationSite(root, origin, overrides);
  const position = propertyAt(object, ["gateways"]);
  const list = position.property && unwrap(position.property.initializer);
  if (position.editability.kind === "spread" || !list || !ts.isArrayLiteralExpression(list) || !list.elements.every(ts.isStringLiteralLike)) {
    throw new EditError(422, `Make the gateway selection in ${origin} a literal list before removing the gateway.`);
  }
  const matches = list.elements.filter(ts.isStringLiteralLike).filter(element => element.text === gateway);
  if (matches.length !== 1) throw new EditError(422, `The selection in ${origin} changed. Refresh before removing the gateway.`);
  overrides.set(file, removeElement(text, list, matches[0]!, source));
}

function markImplicitGatewayRemoved(root: string, key: "http" | "websocket", overrides: Map<string, string>): void {
  const file = assertWritable(root, "framework.config.ts");
  const text = new SourceFiles(overrides).text(file);
  const { source, object } = objectCall(file, text, "defineFrameworkConfig");
  const field = findProperty(object, "apiGateways");
  if (field.spread || field.property && !ts.isPropertyAssignment(field.property)) {
    throw new EditError(422, "Make the API gateway registry explicit in source before removing the default gateway.");
  }
  if (!field.property) {
    overrides.set(file, insertExpression(text, source, object, ["apiGateways"], `[{ ${key}: false }]`));
    return;
  }
  const value = unwrap(field.property.initializer);
  if (ts.isArrayLiteralExpression(value)) {
    const end = value.end - 1;
    overrides.set(file, text.slice(0, end) + `${value.elements.length && !value.elements.hasTrailingComma ? "," : ""} { ${key}: false }` + text.slice(end));
    return;
  }
  overrides.set(file, text.slice(0, value.getStart(source)) + `[${value.getText(source)}, { ${key}: false }]` + text.slice(value.end));
}

function removeGateway(root: string, state: StudioState, id: string, overrides: Map<string, string>): void {
  const models = Object.values(state.snapshot.models);
  const gateways = models.flatMap(model => gatewaysOf(model).filter(gateway => gateway.id === id));
  const gateway = gateways[0];
  if (!gateway || gateways.some(item => item.origin !== gateway.origin)) {
    throw new EditError(422, "Select a gateway with a consistent source declaration.");
  }
  const origins = new Set<string>();
  for (const model of models) {
    const current = gatewaysOf(model).find(item => item.id === id);
    if (!current) continue;
    if (current.origin && !isDeveloperOwned(model, id)) throw new EditError(422, "This gateway's declaration is protected.");
    if (current.protocol === "agentcore") {
      for (const agent of model.targets.filter(target => target.compute.kind === "agent" && target.compute.gateways?.includes(current.key))) {
        if (!isDeveloperOwned(model, agent.ref)) throw new EditError(422, `The gateway selection on ${agent.ref} is protected.`);
        for (const origin of agent.origins) origins.add(origin);
      }
    } else {
      for (const route of model.routes.filter(route => current.routes.includes(route.id))) {
        if (!isDeveloperOwned(model, route.id)) throw new EditError(422, `The binding for ${route.id} is protected.`);
        origins.add(route.origin);
      }
    }
  }
  for (const origin of origins) {
    if (gateway.protocol === "agentcore") detachAgentGateway(root, origin, gateway.key, overrides);
    else detachRoute(root, origin, overrides);
  }
  if (id === "gateway:websocket") {
    const publishers = new Set(models.flatMap(model => model.targets
      .filter(target => target.role === "http" && model.edges.some(edge => edge.from === target.ref && edge.to === id && edge.relation === "manageConnections"))
      .flatMap(target => target.origins)));
    for (const origin of publishers) removeLiteralProperty(root, origin, ["cloud", "manageConnections"], overrides);
  }
  if (gateway.protocol !== "agentcore" && id === `gateway:${gateway.protocol}` && !gateway.origin) {
    markImplicitGatewayRemoved(root, gateway.protocol, overrides);
    return;
  }
  if (!gateway.origin) throw new EditError(422, "Locate the gateway declaration in source before removing it.");
  const { file, source, text, expression } = declarationSite(root, gateway.origin, overrides);
  const property = expression.parent;
  if (!ts.isPropertyAssignment(property) || !ts.isObjectLiteralExpression(property.parent) || hasComments(property.getText(source))) {
    throw new EditError(422, "The gateway declaration is computed or commented. Remove it in source.");
  }
  const next = gateway.protocol !== "agentcore" && id === `gateway:${gateway.protocol}`
    ? text.slice(0, expression.getStart(source)) + "false" + text.slice(expression.end)
    : removeProperty(text, source, property.parent, property);
  overrides.set(file, pruneImports(file, text, next));
}

export function detachGatewayTool(root: string, state: StudioState, gatewayId: string, tool: string, overrides: Map<string, string>): void {
  const gateway = Object.values(state.snapshot.models).flatMap(model => model.gateways ?? []).find(item => item.id === gatewayId);
  const files = new SourceFiles(overrides);
  const origin = gateway?.protocol === "agentcore" ? parseOrigin(gateway.origin) : undefined;
  const located = locateConfigSource(path.join(root, "framework.config.ts"), { repositoryRoot: root, host: files.host() });
  const entry = origin && findEntry(located, origin), expression = entry && entryValue(files, entry);
  const declaration = origin && expression && declarationObject(expression, origin.section, origin.chain);
  const list = declaration && !("unsupported" in declaration) ? propertyAt(declaration.object, ["tools"]).property : undefined;
  const array = list && unwrap(list.initializer);
  const matches = array && ts.isArrayLiteralExpression(array) && array.elements.every(ts.isStringLiteralLike)
    ? array.elements.filter(item => ts.isStringLiteralLike(item) && item.text === tool) : undefined;
  if (!entry || !array || !ts.isArrayLiteralExpression(array) || matches?.length !== 1) {
    throw new EditError(422, `Open ${gatewayId} in source and remove ${tool} from its computed tool list before reviewing removal.`);
  }
  const file = assertWritable(root, toRelative(root, entry.file));
  overrides.set(file, removeElement(files.text(file), array, matches[0]!, files.get(file)));
}

/** Replace only an explicit list owned by the selected declaration; computed source stays source-owned. */
export function planGatewayOperation(root: string, state: StudioState, raw: GatewayOperation, overrides: Map<string, string>): void {
  const edit = readGatewayOperation(raw);
  if (edit.kind === "removeGatewayRoute") return removeGatewayRoute(root, state, edit, overrides);
  if (edit.kind === "removeGateway") return removeGateway(root, state, edit.gateway, overrides);
  if (edit.kind === "gatewayDeploy" || edit.kind === "gatewayAuthorization" || edit.kind === "gatewayCognito" || edit.kind === "gatewayLambdaAuthorizer") {
    const models = Object.values(state.snapshot.models);
    const gateways = models.map(model => gatewaysOf(model).find(gateway => gateway.id === edit.gateway));
    const origin = gateways[0]?.origin;
    if (!origin || gateways.some(gateway => gateway?.origin !== origin)) throw new EditError(422, "Declare the gateway in both modes before changing its settings.");
    if (edit.kind === "gatewayDeploy") {
      planDeploy(root, state, { kind: "deploy", target: edit.gateway, value: edit.value }, overrides);
      return;
    }
    const apis = gateways.filter((gateway): gateway is ModelApiGateway => !!gateway && gateway.protocol !== "agentcore");
    if (apis.length !== models.length || models.some(model => !isDeveloperOwned(model, edit.gateway))) throw new EditError(422, "Choose a developer-owned API gateway declared in both modes.");
    if (edit.kind === "gatewayCognito") return planCognitoAuthorizer(root, state, apis, edit, overrides);
    if (edit.kind === "gatewayLambdaAuthorizer") return planLambdaAuthorizer(root, state, apis, edit, overrides);
    return writeSwitch(declarationSite(root, origin, overrides), "authorization", edit.enabled, overrides);
  }
  writeGatewayOperation(root, state, edit, overrides);
}

function writeGatewayOperation(root: string, state: StudioState, edit: Extract<GatewayOperation, { kind: "agentGateways" | "gatewayTools" }>, overrides: Map<string, string>, newTool?: string): void {
  const models = Object.values(state.snapshot.models);
  const gateway = edit.kind === "agentGateways" ? undefined : models.flatMap(model => model.gateways ?? []).find(item => item.id === edit.gateway && item.protocol === "agentcore");
  const target = edit.kind === "agentGateways" ? models.flatMap(model => model.targets).find(item => item.ref === edit.target && item.kind === "agent") : undefined;
  const origin = target?.origins[0] ?? (gateway?.protocol === "agentcore" ? gateway.origin : undefined);
  if (!origin) throw new EditError(422, "Select an explicit agent or AgentCore Gateway declaration.");
  if (edit.kind === "agentGateways") for (const id of edit.gateways) if (!models.every(model => model.gateways?.some(gateway => gateway.protocol === "agentcore" && gateway.key === id))) throw new EditError(422, "Select existing AgentCore gateways declared in both modes.");
  if (edit.kind === "gatewayTools") for (const id of edit.tools) if (id !== newTool && !models.every(model => model.targets.some(target => target.role === "tool" && target.id === id))) throw new EditError(422, "Select existing Lambda tool identifiers declared in both modes.");
  const { file, source, text, object } = declarationSite(root, origin, overrides);
  const key = edit.kind === "agentGateways" ? "gateways" : "tools";
  const list = edit.kind === "agentGateways" ? edit.gateways : edit.tools;
  const position = propertyAt(object, [key]);
  if (["spread", "unsupported"].includes(position.editability.kind) || position.editability.kind === "computed" && !position.property) throw new EditError(422, "This connection list is computed. Edit its source expression.");
  const array = position.property && unwrap(position.property.initializer);
  if (array && (!ts.isArrayLiteralExpression(array) || array.elements.some(item => !ts.isStringLiteralLike(item)) || hasComments(array.getText(source)))) throw new EditError(422, "This connection list is computed or commented. Edit it in source.");
  const next = JSON.stringify(list);
  overrides.set(file, array ? text.slice(0, array.getStart(source)) + next + text.slice(array.end) : insertExpression(text, source, position.container, position.missing, next));
}
