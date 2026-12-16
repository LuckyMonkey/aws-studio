import { Cloud, Laptop, type LucideIcon } from "lucide-react";
import { usePublishSightline } from "../../sightline/bridge";
import { useQuery } from "@tanstack/react-query";
import type { Mode } from "../../../shared/model";
import { api } from "../../api";
import { useStudio } from "../../studio";
import { LAUNCH_URL_PARAMS, consumeLaunchToken, isUnauthenticatedSocketUrl, launchConnectionUrl } from "../../websockets/launch";
import { WebSocketTester } from "./WebSocketTester";
import { documentSupportClasses, pageBodyClasses } from "../DocumentUI";
import { cx } from "../../ui/classes";
import { RetryNotice } from "../RetryNotice";

/**
 * One WebSocket panel for the selected Source mode: local-ws-dev-server in
 * Development, the deployed API Gateway stage in Production. Only a production
 * deployment builds the WebSocket API; development runs its handlers under Compose.
 *
 * Discard credentials from stale launch links before prefilling connection data.
 * The selected mode supplies the default for a plain connection.
 */

const refusedAuthenticatedLaunch = consumeLaunchToken() !== null;
// Without a fallback these are the launch link's own URLs, or empty when it names none.
const launchLocal = launchConnectionUrl(LAUNCH_URL_PARAMS.local, undefined);
const launchApiGateway = launchConnectionUrl(LAUNCH_URL_PARAMS.apiGateway, undefined);

const PANELS = {
  dev: { icon: Laptop, title: "Local", description: "local-ws-dev-server under Compose" },
  prod: { icon: Cloud, title: "AWS", description: "The deployed API Gateway WebSocket stage" },
} as const satisfies Record<Mode, { icon: LucideIcon; title: string; description: string }>;

export function WebSockets() {
  const { mode } = useStudio();
  return <WebSocketsWorkspace mode={mode} />;
}

export function WebSocketsWorkspace({ mode }: { readonly mode: Mode }) {
  const defaults = useQuery({ queryKey: ["websocket-defaults"], queryFn: api.webSocketDefaults, staleTime: Number.POSITIVE_INFINITY, retry: false });
  usePublishSightline("websockets", () => ({ availability: defaults.isPending ? "loading" : defaults.error ? "error" : "available" }));
  const fallback = defaults.data ?? { local: "", apiGateway: "" };
  const fromLink = refusedAuthenticatedLaunch ? "" : mode === "dev" ? launchLocal : launchApiGateway;
  const suggested = fromLink || (mode === "dev" ? fallback.local.trim() : fallback.apiGateway.trim());
  const url = isUnauthenticatedSocketUrl(suggested) ? suggested : "";
  const panel = PANELS[mode];
  const firstReadPending = defaults.isPending && defaults.errorUpdatedAt === 0;
  const detail = defaults.error?.message.trim().replace(/\.+$/, "");
  const reason = detail ? `${detail}${/[!?]$/.test(detail) ? "" : "."} ` : "";
  return (
    <div className="flex h-full min-h-0 flex-col">
      <h1 className="sr-only">WebSockets</h1>
      {/* The panel's visible header opens the column, 16px below the navbar. */}
      <div className={cx(pageBodyClasses, "flex min-h-0 flex-1 flex-col gap-4 vp-760:overflow-y-auto")}>
        {refusedAuthenticatedLaunch ? <p role="status" className={documentSupportClasses}>Not available in this baseline. The tester accepts unauthenticated WebSocket connections.</p> : null}
        {defaults.error ? (
          <RetryNotice
            message={<>Couldn’t read the WebSocket defaults. {reason}Enter a URL to connect.</>}
            retryLabel="Retry WebSocket settings"
            retrying={defaults.isFetching}
            onRetry={() => void defaults.refetch()}
          />
        ) : defaults.isPending ? (
          <p className={cx(documentSupportClasses, "flex min-h-8 items-center")} role="status">Reading the WebSocket settings…</p>
        ) : null}
        {/* Source switches reset the panel. Retrying settings keeps the current panel mounted. */}
        {firstReadPending ? null : <WebSocketTester key={mode} icon={panel.icon} title={panel.title} description={panel.description} initialConnectionURL={url} />}
      </div>
    </div>
  );
}
