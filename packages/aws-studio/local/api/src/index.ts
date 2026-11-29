import { frameworkRepositoryRoot, loadFrameworkConfig, localDeployInputs } from "aws-studio/config/source";
import express from "express";
import dotenv from "dotenv";
import cors from "cors";
import {
  apiGatewayDeclaration,
  apiGatewayEnabled,
  getAllHttpRoutes,
  getAgentBrowserRoutes,
  getDeclaredHttpMethods,
  getHttpRoutes,
  getLocalTargets,
  isResourceValueReference,
  resourceAttributeKey,
  resolveResourceFromEnv,
  toTargetReference,
  validateFrameworkConfig,
  type FrameworkUserPool,
  type LambdaTarget,
  type ResourceReference,
} from "aws-studio/config";
import { LocalLambdaExecutor, LocalServiceRegistry, readAuthoredLocalInputs, readLocalResourceManifest } from "aws-studio/local";
import { AuthUnavailableError } from "aws-studio/runtime/auth";
import { getLocalBrowserOrigins } from "aws-studio/local/origins";
import {
  applyApiGatewayRouting,
  registerAgentRoute,
  registerApiGatewayErrorHandler,
  registerLambdaRoute,
  registerServiceRoute,
  registerUnmatchedRouteHandler,
} from "../lib/routeProxyHelpers";
import { installDevelopmentHttpIngress } from "../lib/developmentLogs";
import { initializeDevelopmentLogProducer } from "aws-studio/local/development-logs/producer";
import invokeAsyncLambdaFunctions from "./invokeAsyncLambdaFunctions";

// The project this runs for, loaded by root: see loadFrameworkConfig.
const framework = loadFrameworkConfig();

dotenv.config({ path: "./.env" });
validateFrameworkConfig(framework);

const PORT = process.env.PORT || 8080;
const localBrowserOrigins = getLocalBrowserOrigins();
process.env.TRUSTED_FRONTEND_ORIGINS ??= localBrowserOrigins.join(",");

const repositoryRoot = frameworkRepositoryRoot();
const developmentLogProducer = initializeDevelopmentLogProducer({ component: "http-api", repositoryRoot });
const app = express();
const namedGateways = Object.entries(framework.apiGateways ?? {})
  .flatMap(([key, gateway]) => gateway && key !== "http" && gateway.protocol === "http" ? [[key, gateway] as const] : []);
const namedKeys = new Set(namedGateways.map(([key]) => key));
installDevelopmentHttpIngress(app, (path) => {
  const key = /^\/__gateway\/([^/]+)(?:\/|$)/.exec(path)?.[1];
  return key && namedKeys.has(key) ? `gateway:http:${key}` : "gateway:http";
});
applyApiGatewayRouting(app);
const inputs = localDeployInputs(repositoryRoot);
const gatewayCors = (key: string) => cors({
  origin: localBrowserOrigins,
  credentials: true,
  // The session header routes an agent conversation to its session.
  allowedHeaders: ["Content-Type", "Authorization", "X-Amzn-Bedrock-AgentCore-Runtime-Session-Id"],
  // Same derivation as the deployed HTTP API's corsPreflight, so a route
  // added to the manifest cannot be reachable locally but blocked in AWS.
  methods: [...getDeclaredHttpMethods(framework, "local", inputs, key)],
});
// No body parser here: each Lambda route reads its body as raw bytes, the way
// API Gateway hands it to the handler, and a service route streams it through.

const executor = new LocalLambdaExecutor({ config: framework, repositoryRoot });
const serviceRegistry = new LocalServiceRegistry({ config: framework, repositoryRoot });

const REPLAY_POLL_RESTART_DELAY_MS = 1_000;
let replayPollingEnabled = true;
let replayPollTimer: NodeJS.Timeout | undefined;

function stopPolling(): void {
  if (!replayPollingEnabled) return;
  replayPollingEnabled = false;
  if (replayPollTimer) clearTimeout(replayPollTimer);
  replayPollTimer = undefined;
  console.warn("[replay] Polling stopped due to a fatal AWS configuration error.");
}

async function pollReplayQueue(): Promise<void> {
  try {
    await invokeAsyncLambdaFunctions(executor, stopPolling);
  } finally {
    if (replayPollingEnabled) {
      replayPollTimer = setTimeout(
        () => void pollReplayQueue(),
        REPLAY_POLL_RESTART_DELAY_MS,
      );
    }
  }
}

if (
  process.env.DEV_LAMBDA_REPLAY_QUEUE_URL &&
  process.env.DEV_LAMBDA_REPLAY_BUCKET_NAME
) {
  replayPollTimer = setTimeout(() => void pollReplayQueue(), 0);
}

function resolveCognito(authorizer: FrameworkUserPool) {
  try {
    const authored = readAuthoredLocalInputs(repositoryRoot, { ...process.env, FRAMEWORK_MODE: "dev" });
    const manifest = readLocalResourceManifest(repositoryRoot);
    const read = (reference: ResourceReference) => reference.fromEnv || isResourceValueReference(reference)
      ? resolveResourceFromEnv(reference, { env: authored }, "HTTP API authorizer")
      : manifest?.attributes[resourceAttributeKey(reference)];
    const userPoolId = read(authorizer.userPoolId);
    const userPoolClientId = read(authorizer.userPoolClientId);
    if (typeof userPoolId !== "string" || typeof userPoolClientId !== "string")
      throw new Error("The gateway's Cognito pool and client must be supplied by the development inputs or resource export.");
    return { userPoolId, userPoolClientId };
  } catch (error) {
    throw new AuthUnavailableError(error);
  }
}

// Only locally enabled routes are mounted. Each gateway owns its route table,
// CORS methods and authorizer so the same path can be used independently.
const skippedRoutes: string[] = [];
function mountHttpGateway(key: string, authorizer?: FrameworkUserPool) {
  if (!apiGatewayEnabled(framework, key, "local", inputs)) return;
  const mount = key === "http" ? "/api" : `/__gateway/${key}`;
  const httpApp = express();
  applyApiGatewayRouting(httpApp);
  if (key !== "http") httpApp.use(gatewayCors(key));
  const enabledRoutes = getHttpRoutes(framework, "local", inputs, key).map(([, route]) => route);
  const enabled = new Set(enabledRoutes.map(route => route.origin));
  skippedRoutes.push(...getAllHttpRoutes(framework, key)
    .filter(route => !enabled.has(route.origin))
    .map(route => `${mount}${route.path}`));
  let pool: ReturnType<typeof resolveCognito> | undefined;
  const cognito = authorizer ? () => pool ??= resolveCognito(authorizer) : undefined;
  for (const route of enabledRoutes) {
    if (route.type === "lambda") {
      registerLambdaRoute(httpApp, route, toTargetReference("lambda", route.target) as LambdaTarget, executor, cognito);
    } else {
      registerServiceRoute(httpApp, route, serviceRegistry, cognito);
    }
  }
  registerUnmatchedRouteHandler(httpApp, enabledRoutes);
  registerApiGatewayErrorHandler(httpApp);
  app.use(mount, httpApp);
}

for (const [key, gateway] of namedGateways) mountHttpGateway(key, gateway.authorizer);
app.use(gatewayCors("http"));
app.get("/", (_req, res) => {
  res.send("Welcome to the manifest-driven local API server.");
});

// Explicit agent browser routes stream from
// its session process in the invocation runner.
const runnerUrl = process.env.LOCAL_INVOCATION_RUNNER_URL ?? "http://local-invocation-runner:8090";
const localAgentIds = new Set(getLocalTargets(framework, ["agent"], inputs).map((target) => target.id));
for (const { id, path } of getAgentBrowserRoutes(framework)) {
  if (localAgentIds.has(id)) registerAgentRoute(app, id, path, runnerUrl);
}
const defaultGateway = apiGatewayDeclaration(framework, "http");
mountHttpGateway("http", defaultGateway?.protocol === "http" ? defaultGateway.authorizer : undefined);

// Registered after every route, because it is what answers when none of them
// did — including a declared path reached with a method it does not serve.
registerUnmatchedRouteHandler(app, []);
registerApiGatewayErrorHandler(app);

const httpServer = app.listen(PORT, () => {
  console.log(`Local API Dev Server is running on port ${PORT}`);
  console.log(`Trusted browser origins: ${localBrowserOrigins.join(", ")}`);
  if (skippedRoutes.length > 0) {
    console.log(`Skipping locally disabled routes: ${skippedRoutes.join(", ")}`);
  }
  console.log("Service routes resolve directly from framework.config.ts through Compose DNS.");
});


for (const signal of ["SIGTERM", "SIGINT"] as const) process.once(signal, () => {
  replayPollingEnabled = false;
  if (replayPollTimer) clearTimeout(replayPollTimer);
  httpServer.close();
  const deadline = setTimeout(() => process.exit(0), 2000); deadline.unref();
  void executor.close().then(() => developmentLogProducer.close()).finally(() => process.exit(0));
});
