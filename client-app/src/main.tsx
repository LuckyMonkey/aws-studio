/// <reference types="vite/client" />
import { buttonClasses } from "./ui/Button";
import { QueryClient, QueryClientProvider, useQueryClient } from "@tanstack/react-query";
import {
  Outlet,
  RouterProvider,
  createRootRoute,
  createRoute,
  createRouter,
  lazyRouteComponent,
  redirect,
  useNavigate,
  useRouter,
  useSearch,
} from "@tanstack/react-router";
import { StrictMode, useCallback, useEffect } from "react";
import { createRoot } from "react-dom/client";
import { cancelDatabaseWorkbenchBootstrap, startDatabaseWorkbenchBootstrap } from "./database-workbench-query";
import { useSnapshot } from "./snapshot";
import { StudioProvider } from "./studio";
import { GlobalDeploymentObservations } from "./deploy/observations";
import { Shell } from "./views/Shell";
import { WorkspaceNotFound } from "./views/WorkspaceNotFound";
import "./styles.css";
import { preloadMapIcons } from "./icon-images";
import { initializeStudioTheme } from "./theme";
import { PluginPageView } from "./plugins/slots";
import { markStarted, shadeFail, shadeStep } from "./ui/studio-shade";

initializeStudioTheme();
preloadMapIcons();

interface Search {
  readonly select?: string;
  readonly lens?: string;
}

// An exported component gives the entry a React Refresh boundary.
export function Root() {
  const { data, error, isPending, refetch, isFetching } = useSnapshot();
  const client = useQueryClient();
  const { history } = useRouter();
  useEffect(() => history.subscribe(({ location }) => {
    if (!isDirectDatabaseSchema(location.pathname)) cancelDatabaseWorkbenchBootstrap(client);
  }), [client, history]);
  useEffect(() => {
    if (!data && error) cancelDatabaseWorkbenchBootstrap(client);
  }, [client, data, error]);
  const search = useSearch({ from: rootRoute.id });
  const navigate = useNavigate();
  const select = useCallback(
    (id: string | undefined) =>
      void navigate({ to: ".", search: (previous: Search) => ({ ...previous, select: id }) }),
    [navigate],
  );
  useEffect(() => {
    if (!data && error) shadeFail(error instanceof Error ? error.message : "Studio could not read its configuration.");
    else if (isPending) shadeStep("Reading the Fridge configuration…", 0.15);
  }, [data, error, isPending]);
  if (isPending)
    return (
      <main className="mx-auto max-w-[600px] px-6 pt-[calc(12vh+24px)] pb-6 wrap-anywhere" aria-busy="true">
        <h1 className="mt-0 mb-4 font-sans text-step2 font-semibold leading-[1.3]">AWS Studio</h1>
        <p className="mt-0 mb-3" role="status">
          Evaluating the repository’s configuration…
        </p>
        <p className="mt-0 mb-3 text-caption text-graphite">
          Loading the Development and Production maps.
        </p>
      </main>
    );
  if (!data) {
    return (
      <main className="mx-auto max-w-[600px] px-6 pt-[calc(12vh+24px)] pb-6 wrap-anywhere">
        <h1 className="mt-0 mb-4 font-sans text-step2 font-semibold leading-[1.3]">
          Studio couldn’t load the configuration
        </h1>
        <p className="mt-0 mb-3" role="alert">
          {error instanceof Error ? error.message : "The server returned no snapshot."}
        </p>
        <p className="mt-0 mb-3 text-graphite">
          Check that <code>npm run studio</code> is running in this checkout, then try again.
        </p>
        <button
          className={buttonClasses({ variant: "primary" })}
          disabled={isFetching}
          onClick={() => void refetch()}
        >
          {isFetching ? "Connecting…" : "Try again"}
        </button>
      </main>
    );
  }
  return (
    <StudioProvider response={data} selected={search.select} select={select}>
      <GlobalDeploymentObservations />
      <Shell
        refresh={{
          failure: error ? (error instanceof Error ? error.message : "The server returned no snapshot.") : undefined,
          retrying: isFetching,
          retry: () => void refetch(),
        }}
      >
        <Outlet />
      </Shell>
    </StudioProvider>
  );
}

const rootRoute = createRootRoute({
  component: Root,
  staticData: { tabTitle: "Page not found" },
  validateSearch: (search: Record<string, unknown>): Search => ({
    ...(typeof search.select === "string" ? { select: search.select } : {}),
    ...(typeof search.lens === "string" ? { lens: search.lens } : {}),
  }),
});
// The landscape is the home view.
const isometricRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/",
  staticData: { tabTitle: "Map" },
  component: lazyRouteComponent(() => import("./views/Isometric"), "Isometric"),
});
const legacyIsometricRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/isometric",
  beforeLoad: ({ search }) => {
    throw redirect({ to: "/", search, replace: true });
  },
});
const databaseRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/database",
  staticData: { tabTitle: "Database" },
  component: lazyRouteComponent(() => import("./views/Database"), "Database"),
});
const databaseIndexRoute = createRoute({
  getParentRoute: () => databaseRoute,
  path: "/",
  beforeLoad: ({ search, location }) => {
    throw redirect({ to: location.hash === "status" ? "/database/status" : "/database/schema", search, replace: true });
  },
});
const databaseSchemaRoute = createRoute({ getParentRoute: () => databaseRoute, path: "schema", staticData: { tabTitle: "Schema" }, component: () => null });
const databaseHistoryRoute = createRoute({ getParentRoute: () => databaseRoute, path: "history", staticData: { tabTitle: "History & migrations" }, component: () => null });
const databaseStatusRoute = createRoute({ getParentRoute: () => databaseRoute, path: "status", staticData: { tabTitle: "Database status" }, component: () => null });
const databaseSqlRoute = createRoute({ getParentRoute: () => databaseRoute, path: "sql", staticData: { tabTitle: "Saved SQL" }, component: () => null });
const databaseRetentionRoute = createRoute({ getParentRoute: () => databaseRoute, path: "retention", staticData: { tabTitle: "Data retention" }, component: () => null });
const deployRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/deploy",
  staticData: { tabTitle: "Deploy" },
  component: lazyRouteComponent(() => import("./views/Deploy"), "Deploy"),
});
const graphqlRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/graphql",
  staticData: { tabTitle: "GraphQL" },
  component: lazyRouteComponent(() => import("./views/GraphQL"), "GraphQL"),
  validateSearch: (search: Record<string, unknown>): { document?: string; contractUpdate?: string } => ({
    ...(typeof search.document === "string" && search.document.length <= 1000 ? { document: search.document } : {}),
    ...(typeof search.contractUpdate === "string" && search.contractUpdate.length <= 128 ? { contractUpdate: search.contractUpdate } : {}),
  }),
});
const graphqlIndexRoute = createRoute({
  getParentRoute: () => graphqlRoute,
  path: "/",
  beforeLoad: ({ search }) => {
    throw redirect({ to: "/graphql/schema", search, replace: true });
  },
});
const graphqlSchemaRoute = createRoute({ getParentRoute: () => graphqlRoute, path: "schema", staticData: { tabTitle: "Schema" }, component: () => null });
const graphqlExplorerRoute = createRoute({ getParentRoute: () => graphqlRoute, path: "explorer", staticData: { tabTitle: "Explorer" }, component: () => null });
const graphqlClientRoute = createRoute({ getParentRoute: () => graphqlRoute, path: "client", staticData: { tabTitle: "Client" }, component: () => null });
const cognitoRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/cognito",
  staticData: { tabTitle: "Cognito" },
  component: lazyRouteComponent(
    () => import("./views/AuthenticationWorkspace"),
    "AuthenticationWorkspace",
  ),
});
const cognitoIndexRoute = createRoute({
  getParentRoute: () => cognitoRoute,
  path: "/",
  beforeLoad: ({ search }) => {
    throw redirect({ to: "/cognito/user-pools", search, replace: true });
  },
});
const userPoolsRoute = createRoute({
  getParentRoute: () => cognitoRoute,
  path: "user-pools",
  staticData: { tabTitle: "User Pools" },
  component: () => null,
});
const identityPoolsRoute = createRoute({
  getParentRoute: () => cognitoRoute,
  path: "identity-pools",
  staticData: { tabTitle: "Identity Pools" },
  component: () => null,
});
const providersRoute = createRoute({
  getParentRoute: () => cognitoRoute,
  path: "providers",
  staticData: { tabTitle: "Providers" },
  component: () => null,
});
const permissionsRoute = createRoute({
  getParentRoute: () => cognitoRoute,
  path: "permissions",
  staticData: { tabTitle: "Permissions & RBAC" },
  component: () => null,
});
const identityRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/identity-pools",
  beforeLoad: ({ search }) => {
    throw redirect({ to: "/cognito/identity-pools", search, replace: true });
  },
});
const legacyIdentityRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/identity",
  beforeLoad: ({ search }) => {
    throw redirect({ to: "/cognito/identity-pools", search, replace: true });
  },
});
const domainsRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/domains",
  staticData: { tabTitle: "Domains" },
  validateSearch: (search: Record<string, unknown>): { zone?: string; vpc?: string; newZone?: boolean } => ({
    ...(typeof search.zone === "string" ? { zone: search.zone } : {}),
    ...(typeof search.vpc === "string" ? { vpc: search.vpc } : {}),
    ...(search.newZone === true || search.newZone === "true" ? { newZone: true } : {}),
  }),
  component: lazyRouteComponent(() => import("./views/DomainsWorkspace"), "DomainsWorkspace"),
});
const webSocketsRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/websockets",
  staticData: { tabTitle: "WebSockets" },
  component: lazyRouteComponent(() => import("./views/websockets/WebSockets"), "WebSockets"),
});
const pluginPageRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/plugins/$plugin/$page",
  component: function PluginPage() {
    const { plugin, page } = pluginPageRoute.useParams();
    return <PluginPageView plugin={plugin} page={page} />;
  },
});
const routeTree = rootRoute.addChildren([
  pluginPageRoute,
  isometricRoute,
  legacyIsometricRoute,
  databaseRoute.addChildren([databaseIndexRoute, databaseSchemaRoute, databaseHistoryRoute, databaseStatusRoute, databaseSqlRoute, databaseRetentionRoute]),
  deployRoute,
  graphqlRoute.addChildren([graphqlIndexRoute, graphqlSchemaRoute, graphqlExplorerRoute, graphqlClientRoute]),
  cognitoRoute.addChildren([cognitoIndexRoute, userPoolsRoute, identityPoolsRoute, providersRoute, permissionsRoute]),
  identityRoute,
  legacyIdentityRoute,
  domainsRoute,
  webSocketsRoute,
]);
// The fridge serves Studio under /aws-studio (vite base): the router shares that base path.
const routerOptions = { routeTree, basepath: import.meta.env.BASE_URL.replace(/\/$/, "") || "/", notFoundMode: "root", defaultNotFoundComponent: WorkspaceNotFound } as const;
function createStudioRouter() {
  return createRouter(routerOptions);
}
function isDirectDatabaseSchema(pathname: string) {
  return pathname === "/database/schema" || pathname === "/database/schema/";
}
interface Application {
  readonly root: ReturnType<typeof createRoot>;
  readonly queryClient: QueryClient;
  readonly router: ReturnType<typeof createStudioRouter>;
}
const previous = import.meta.hot?.data.application as Application | undefined;
const router = previous?.router ?? createStudioRouter();
if (previous) router.update(routerOptions);

declare module "@tanstack/react-router" {
  interface Register {
    router: typeof router;
  }
  interface StaticDataRouteOption {
    tabTitle?: string;
  }
}

const application = previous ?? {
  root: createRoot(document.getElementById("root")!),
  queryClient: new QueryClient(),
  router,
};
if (import.meta.hot) {
  // Replacing an entry must retain React ownership, caches and the mounted draft.
  // React Refresh updates components; unmount only when the entry is removed.
  import.meta.hot.dispose((data) => {
    data.application = application;
  });
  import.meta.hot.prune(() => {
    cancelDatabaseWorkbenchBootstrap(application.queryClient);
    application.root.unmount();
    application.queryClient.clear();
    application.router.history.destroy();
  });
}

if (!previous) {
  if (isDirectDatabaseSchema(window.location.pathname) && window.location.hash !== "#status") {
    startDatabaseWorkbenchBootstrap(application.queryClient);
  }
  application.root.render(
    <StrictMode>
      <QueryClientProvider client={application.queryClient}>
        <RouterProvider router={router} />
      </QueryClientProvider>
    </StrictMode>,
  );
}

markStarted();
shadeStep("Starting the visualization…", 0.2);
