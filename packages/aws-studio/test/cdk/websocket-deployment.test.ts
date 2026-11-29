import { applicationVpc as fixtureVpc, defaults } from "./support/declarations";
import assert from "node:assert/strict";
import test from "node:test";
import * as cdk from "aws-cdk-lib";
import { Template } from "aws-cdk-lib/assertions";
import * as cognito from "aws-cdk-lib/aws-cognito";
import { defineFrameworkConfig, defineInputs, defineStacks, input as authoredInput, stack as nativeStack, cdk as nativeResource, deployInputsFrom, getAllHttpRoutes, getFrameworkTargets, getHttpRoutes, getWebSocketAuthorizerIn, getWebSocketRoutesIn, listDeployConditions, type CloudMode, type DeployInputs, type FrameworkConfig } from "aws-studio/config";

import { createFrameworkWorkloads } from "aws-studio/cdk/framework-composition";
import { finalizeFrameworkResources, initializeFrameworkResources, linkResources } from "aws-studio/cdk/framework-resources";

const env = { account: "111122223333", region: "us-east-1" };
const cognitoEnvironment = { USER_POOL_ID: "us-east-1_pool", USER_POOL_CLIENT_ID: "client" };

const framework: FrameworkConfig = defineFrameworkConfig({ networks: [fixtureVpc],
  defaults,
  http: [{ "/verify-session": { directory: "compute/http/verify-session", methods: ["GET"] } }],
  webSocket: [{
    $connect: {
      directory: "compute/websocket/ws-connect-route",
      authorizer: { directory: "compute/websocket/ws-authorizer", environment: cognitoEnvironment },
    },
    $default: { directory: "compute/websocket/ws-default-route", cloud: { manageConnections: true } },
  }],
  events: [],
  services: [],
} as never);

const { resources: _derivedResources, ...frameworkInput } = framework;

function workloadsFor(mode: CloudMode, config: FrameworkConfig = framework, inputs?: DeployInputs, bundling = true) {
  const app = new cdk.App({ context: {
    "@aws-cdk/aws-lambda:useCdkManagedLogGroup": true,
    ...(bundling ? {} : { "aws:cdk:bundling-stacks": [] }),
  } });
  initializeFrameworkResources(app, { config, mode, deployment: `example-${mode}`, readers: { env: {} } });
  const identity = new cdk.Stack(app, "Identity", { env });
  const userPool = new cognito.UserPool(identity, "Pool");
  const workloads = createFrameworkWorkloads(app, {
    env,
    stackId: (name) => `example-${mode}-${name}`,
    config,
    cloud: { mode, inputs },
    cognito: { userPool, userPoolClient: userPool.addClient("Client") },
    readers: { env: {} },
    frontendUrls: [],
  });
  finalizeFrameworkResources(app);
  return workloads;
}

const webSocketTargets = ["lambda:ws-connect-route", "lambda:ws-authorizer", "lambda:ws-default-route"] as const;

test("an HTTP notification publisher gets only its application's WebSocket management grant", () => {
  const config = defineFrameworkConfig({
    ...frameworkInput,
    http: [{ "/notify": {
      id: "notifications", directory: "compute/http/verify-session", methods: ["POST"],
      cloud: { manageConnections: true },
    } }],
  } as never);
  const workloads = workloadsFor("prod", config);
  const template = Template.fromStack(workloads.webSocketApi!);
  const policies = template.findResources("AWS::IAM::Policy");
  const publisher = Object.entries(policies).find(([id]) => id.startsWith("NotificationsManageConnectionsPolicy"));
  assert.ok(publisher, "the WebSocket stack owns the policy to avoid reverse stack dependencies");
  const statement = publisher[1].Properties.PolicyDocument.Statement[0];
  assert.equal(statement.Action, "execute-api:ManageConnections");
  assert.notEqual(statement.Resource, "*");
  assert.match(JSON.stringify(statement.Resource), /MyWebSocketAPI/);
  assert.match(JSON.stringify(statement.Resource), /prod/);
});

test("a dev deployment builds no WebSocket API or handlers: local-ws-dev-server runs them under Compose", () => {
  const workloads = workloadsFor("dev");
  assert.equal(workloads.webSocketApi, undefined);
  assert.equal(workloads.webSocketHandlers, undefined);
  assert.equal(workloads.httpHandlers, undefined);
  assert.equal(workloads.httpApi, undefined);
  for (const reference of webSocketTargets) assert.equal(workloads.targets.get(reference), undefined, `${reference} is not built`);
  assert.deepEqual(workloads.skippedTargets.conditionNotMet, []);
  assert.deepEqual([...workloads.skippedTargets.notInThisDeployment].sort(), ["lambda:verify-session", ...webSocketTargets].sort());
});

test("a prod deployment builds the WebSocket API, its handlers and their connection-management permission", () => {
  const workloads = workloadsFor("prod");
  assert.ok(workloads.webSocketApi && workloads.webSocketHandlers);
  for (const reference of webSocketTargets) assert.ok(workloads.targets.get(reference), `${reference} is built`);
  assert.deepEqual(workloads.skippedTargets.notInThisDeployment, []);

  const api = Template.fromStack(workloads.webSocketApi);
  api.resourceCountIs("AWS::ApiGatewayV2::Route", 2);
  api.resourceCountIs("AWS::ApiGatewayV2::Authorizer", 1);
  api.hasResourceProperties("AWS::IAM::Policy", {
    PolicyDocument: { Statement: [{ Action: "execute-api:ManageConnections", Effect: "Allow" }] },
  });
  assert.ok(Object.keys(api.findOutputs("WebSocketAPIEndpoint")).length === 1);
});

test("explicitly disabled WebSocket handlers build no gateway or orphan authorizer", () => {
  const config = defineFrameworkConfig({ ...frameworkInput, webSocket: [{
    $connect: { ...framework.webSocket.$connect, deploy: "none", authorizer: { ...framework.webSocket.$connect.authorizer!, deploy: "none" } },
    $default: { ...framework.webSocket.$default, deploy: "none" },
  }] } as never);
  for (const mode of ["dev", "prod"] as const) {
    const workloads = workloadsFor(mode, config);
    assert.equal(workloads.webSocketApi, undefined, mode);
    assert.equal(workloads.webSocketHandlers, undefined, mode);
    assert.equal(workloads.skippedTargets.disabled.length, 3, mode);
  }
});

test("a condition removes the WebSocket route, handler and connection-management permission together", () => {
  const resources = defineInputs({ realtime: authoredInput.fromEnv("REALTIME").enum("enabled", "disabled") });
  const config = defineFrameworkConfig({ ...frameworkInput, inputs: resources, webSocket: [{
    $connect: framework.webSocket.$connect,
    $default: { ...framework.webSocket.$default, deploy: { when: { resource: resources.realtime, equals: "enabled" } } },
  }] } as never);
  const workloads = workloadsFor("prod", config, deployInputsFrom({ env: { REALTIME: "disabled" } }));
  assert.ok(workloads.webSocketApi && workloads.webSocketHandlers);
  assert.equal(workloads.targets.get("lambda:ws-default-route"), undefined);
  assert.deepEqual(workloads.skippedTargets.conditionNotMet, ["lambda:ws-default-route"]);
  Template.fromStack(workloads.webSocketApi).resourceCountIs("AWS::ApiGatewayV2::Route", 1);
  Template.fromStack(workloads.webSocketApi).resourceCountIs("AWS::IAM::Policy", 0);
});

test("an enabled authorizer without an enabled route creates no orphan Lambda or API", () => {
  const config = defineFrameworkConfig({ ...frameworkInput, webSocket: [{
    $connect: { ...framework.webSocket.$connect, deploy: "none" },
    $default: { ...framework.webSocket.$default, deploy: "none" },
  }] } as never);
  const workloads = workloadsFor("prod", config);
  assert.equal(workloads.webSocketApi, undefined);
  assert.equal(workloads.webSocketHandlers, undefined);
  assert.ok(workloads.skippedTargets.notInThisDeployment.includes("lambda:ws-authorizer"));
});

test("declared gateways isolate routes and keep default API stack identities", () => {
  class GatewayIdentity extends cdk.Stack {
    readonly pool = new cognito.UserPool(this, "Pool");
    readonly client = this.pool.addClient("Client");
  }
  const stacks = defineStacks({ gatewayIdentity: nativeStack<GatewayIdentity>() });
  const authorizer = {
    userPoolId: stacks.gatewayIdentity.pool.userPoolId,
    userPoolClientId: stacks.gatewayIdentity.client.userPoolClientId,
  };
  const config = defineFrameworkConfig({
    ...frameworkInput,
    stacks,
    apiGateways: {
      http: { protocol: "http", authorizer },
      reports: { protocol: "http", authorizer, tags: { area: "reports" } },
      websocket: { protocol: "websocket" },
      notifications: { protocol: "websocket" },
    },
    http: {
      "/verify-session": framework.http["/verify-session"],
      report: { directory: "compute/http/demo-broken", route: "/verify-session", gateway: "reports", methods: ["POST"], auth: true },
    },
    webSocket: {
      ...framework.webSocket,
      notification: { id: "notification", directory: "compute/websocket/ws-disconnect-route", route: "$default", gateway: "notifications", cloud: { manageConnections: true } },
    },
  });
  const app = new cdk.App({ context: { "@aws-cdk/aws-lambda:useCdkManagedLogGroup": true } });
  initializeFrameworkResources(app, { config, mode: "prod", deployment: "example-prod", readers: { env: {} } });
  const gatewayIdentity = new GatewayIdentity(app, "GatewayIdentity", { env });
  linkResources(gatewayIdentity, stacks.gatewayIdentity);
  const legacyIdentity = new cdk.Stack(app, "LegacyIdentity", { env });
  const legacyPool = new cognito.UserPool(legacyIdentity, "Pool");
  const workloads = createFrameworkWorkloads(app, {
    env,
    stackId: name => `example-prod-${name}`,
    config,
    cloud: { mode: "prod" },
    cognito: { userPool: legacyPool, userPoolClient: legacyPool.addClient("Client") },
    frontendUrls: [],
  });
  finalizeFrameworkResources(app);

  assert.equal(workloads.httpApi?.stackName, "example-prod-HttpApiGatewayStack");
  assert.equal(workloads.webSocketApi?.stackName, "example-prod-WebSocketApiStack");
  const defaultHttp = Template.fromStack(workloads.httpApi!);
  defaultHttp.resourceCountIs("AWS::ApiGatewayV2::Route", 1);
  defaultHttp.hasResourceProperties("AWS::ApiGatewayV2::Route", { RouteKey: "GET /verify-session" });
  const reports = Template.fromStack(workloads.httpApis.reports!);
  reports.resourceCountIs("AWS::ApiGatewayV2::Route", 1);
  reports.hasResourceProperties("AWS::ApiGatewayV2::Api", { Tags: { area: "reports" } });
  reports.hasResourceProperties("AWS::ApiGatewayV2::Route", { RouteKey: "POST /verify-session", AuthorizationType: "JWT" });
  const reportAuthorizers = reports.findResources("AWS::ApiGatewayV2::Authorizer");
  assert.match(JSON.stringify(reportAuthorizers), /GatewayIdentity:ExportsOutputRef/);
  assert.doesNotMatch(JSON.stringify(reportAuthorizers), /LegacyIdentity/);

  const defaultWebSocket = Template.fromStack(workloads.webSocketApi!);
  defaultWebSocket.resourceCountIs("AWS::ApiGatewayV2::Route", 2);
  defaultWebSocket.resourceCountIs("AWS::ApiGatewayV2::Authorizer", 1);
  const notifications = Template.fromStack(workloads.webSocketApis.notifications!);
  notifications.resourceCountIs("AWS::ApiGatewayV2::Route", 1);
  notifications.resourceCountIs("AWS::ApiGatewayV2::Authorizer", 0);
  notifications.hasResourceProperties("AWS::ApiGatewayV2::Route", { RouteKey: "$default" });
  assert.match(JSON.stringify(notifications.findResources("AWS::IAM::Policy")), /NotificationManageConnectionsPolicy/);
  assert.doesNotMatch(JSON.stringify(defaultWebSocket.findResources("AWS::IAM::Policy")), /NotificationManageConnectionsPolicy/);
});

test("gateway deploy settings filter local and production routes independently of their handlers", () => {
  const inputs = defineInputs({
    pool: authoredInput.value("us-east-1_pool"),
    client: authoredInput.value("client"),
    realtime: authoredInput.fromEnv("REALTIME").enum("enabled", "disabled"),
  });
  const config = defineFrameworkConfig({
    ...frameworkInput,
    inputs,
    apiGateways: {
      http: { protocol: "http", authorizer: { userPoolId: inputs.pool, userPoolClientId: inputs.client }, deploy: "local-only" },
      websocket: { protocol: "websocket", deploy: "cloud-only" },
      notifications: { protocol: "websocket", deploy: { when: { resource: inputs.realtime, equals: "enabled" } } },
    },
  });
  const disabled = deployInputsFrom({ env: { REALTIME: "disabled" } });
  const enabled = deployInputsFrom({ env: { REALTIME: "enabled" } });
  assert.deepEqual(listDeployConditions(config).map(condition => condition.equals), ["enabled"]);
  assert.deepEqual(getHttpRoutes(config, "local", enabled).map(([path]) => path), ["/verify-session"]);
  assert.deepEqual(getHttpRoutes(config, "cloud", enabled), []);
  assert.deepEqual(getWebSocketRoutesIn(config, "local", enabled), {});
  assert.deepEqual(Object.keys(getWebSocketRoutesIn(config, "cloud", enabled)), ["$connect", "$default"]);
  assert.equal(getWebSocketAuthorizerIn(config, "local", enabled), undefined);
  assert.equal(getWebSocketAuthorizerIn(config, "cloud", enabled), "lambda:ws-authorizer");
  const prod = workloadsFor("prod", config, disabled);
  assert.equal(prod.httpApi, undefined);
  assert.ok(prod.targets.get("lambda:verify-session"));
  assert.equal(prod.webSocketApi?.stackName, "example-prod-WebSocketApiStack");
  assert.equal(prod.webSocketApis.notifications, undefined);
  assert.ok(workloadsFor("prod", config, enabled).webSocketApis.notifications);
  assert.equal(workloadsFor("dev", config, enabled).webSocketApi, undefined);
});

test("both lanes and enabled authorization preserve default templates with and without bundling", () => {
  const inputs = defineInputs({
    pool: authoredInput.value("us-east-1_pool"),
    client: authoredInput.value("client"),
  });
  const authorizer = { userPoolId: inputs.pool, userPoolClientId: inputs.client };
  const http = { "/verify-session": { ...framework.http["/verify-session"]!, auth: true } } as const;
  const original = defineFrameworkConfig({
    ...frameworkInput,
    inputs,
    http,
    apiGateways: { http: { protocol: "http", authorizer }, websocket: { protocol: "websocket" } },
  });
  const configured = defineFrameworkConfig({
    ...frameworkInput,
    inputs,
    http,
    apiGateways: {
      http: { protocol: "http", authorizer, deploy: "both", authorization: true },
      websocket: { protocol: "websocket", deploy: "both", authorization: true },
    },
  });
  function capture(config: FrameworkConfig, mode: CloudMode, bundling: boolean) {
    const workloads = workloadsFor(mode, config, undefined, bundling);
    return [workloads.httpApi, workloads.webSocketApi, workloads.httpHandlers, workloads.webSocketHandlers]
      .flatMap(stack => stack ? [[stack.stackName, Template.fromStack(stack).toJSON()]] : []);
  }
  for (const mode of ["dev", "prod"] as const) {
    for (const bundling of [false, true]) {
      assert.deepEqual(capture(configured, mode, bundling), capture(original, mode, bundling), `${mode}, bundling ${bundling}`);
    }
  }
});

test("authorizer toggles retain declarations and never publish protected HTTP routes to public ingress", () => {
  const inputs = defineInputs({
    pool: authoredInput.value("us-east-1_pool"),
    client: authoredInput.value("client"),
  });
  const declarations = {
    ...frameworkInput,
    inputs,
    apiGateways: {
      http: { protocol: "http", authorizer: { userPoolId: inputs.pool, userPoolClientId: inputs.client }, authorization: false },
      websocket: { protocol: "websocket", authorization: false },
    },
    http: {
      ...framework.http,
      "/reports": { directory: "compute/http/demo-broken", methods: ["POST"], auth: true },
    },
  } as const;
  const config = defineFrameworkConfig(declarations);
  assert.deepEqual(getAllHttpRoutes(config).map(route => [route.path, Boolean(route.auth)]), [["/verify-session", false], ["/reports", true]]);
  for (const scope of ["local", "cloud"] as const) {
    assert.deepEqual(getHttpRoutes(config, scope).map(([path]) => path), ["/verify-session"]);
    assert.equal(getWebSocketAuthorizerIn(config, scope), undefined);
    assert.deepEqual(Object.keys(getWebSocketRoutesIn(config, scope)), ["$connect", "$default"]);
  }
  const prod = workloadsFor("prod", config);
  assert.ok(prod.targets.get("lambda:ws-authorizer"));
  const http = Template.fromStack(prod.httpApi!);
  http.resourceCountIs("AWS::ApiGatewayV2::Authorizer", 0);
  http.resourceCountIs("AWS::ApiGatewayV2::Route", 1);
  http.hasResourceProperties("AWS::ApiGatewayV2::Route", { RouteKey: "GET /verify-session" });
  const ws = Template.fromStack(prod.webSocketApi!);
  ws.resourceCountIs("AWS::ApiGatewayV2::Authorizer", 0);
  ws.resourceCountIs("AWS::ApiGatewayV2::Route", 2);
  assert.throws(() => defineFrameworkConfig({
    ...frameworkInput,
    apiGateways: { notifications: { protocol: "websocket", authorization: true } },
  }), /requires an authorizer on its \$connect route/);
  assert.throws(() => defineFrameworkConfig({
    ...declarations,
    services: { "/reports/*": { directory: "compute/services/reports", methods: ["POST"], cloud: { vpc: fixtureVpc } } },
  }), /both accept POST \/reports/);
});

test("removing default gateways suppresses implicit ingress and preserves detached service and Lambda targets", () => {
  const unboundService = { directory: "compute/services/example-service", methods: "*", route: false, deploy: "local-only", cloud: { vpc: fixtureVpc } } as const;
  const config = defineFrameworkConfig({
    ...frameworkInput,
    apiGateways: { http: false, websocket: false },
    services: { "/example-service/*": unboundService },
  });
  assert.deepEqual(getAllHttpRoutes(config), []);
  assert.deepEqual(getWebSocketRoutesIn(config, "local"), {});
  const targets = getFrameworkTargets(config).map(target => target.reference);
  assert.ok(targets.includes("service:example-service"));
  const prod = workloadsFor("prod", config);
  assert.equal(prod.httpApi, undefined);
  assert.equal(prod.webSocketApi, undefined);
  assert.ok(prod.targets.get("lambda:verify-session"));
  assert.ok(prod.targets.get("lambda:ws-connect-route"));
  const restored = defineFrameworkConfig({ ...frameworkInput, services: { "/example-service/*": unboundService } });
  assert.deepEqual(getAllHttpRoutes(restored).map(route => route.path), ["/verify-session"]);
});
