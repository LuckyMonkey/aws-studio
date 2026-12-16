/**
 * How client-app's launch link (client-app/src/lib/studioWebSockets.ts) hands
 * Studio's WebSockets workspace its connection URLs and a Cognito token.
 */

/**
 * The token from the URL fragment, removed from the address bar and history at
 * once. A fragment is never sent with the HTTP request.
 */
export function consumeLaunchToken(): string | null {
  const token = new URLSearchParams(window.location.hash.slice(1)).get("token");
  if (token) {
    window.history.replaceState(
      window.history.state,
      "",
      window.location.pathname + window.location.search,
    );
  }
  return token;
}

/**
 * The query parameters client-app opens the workspace with, one per panel. They
 * are not secret, so they stay in the query, where a reload still finds them;
 * only the token travels in the fragment.
 */
export const LAUNCH_URL_PARAMS = {
  local: "localWsUrl",
  apiGateway: "apiGatewayWsUrl",
} as const;

/**
 * The connection URL a launch link names in `param`, or `fallback` (the
 * exported local setting) when it names none. A value that is not a ws: or wss: URL
 * is ignored rather than prefilled.
 */
export function launchConnectionUrl(param: string, fallback: string | undefined): string {
  const query = new URLSearchParams(window.location.search);
  const value = query.get(param)?.trim();
  if (value && isUnauthenticatedSocketUrl(value)) return value;
  if (value) {
    query.delete(param);
    const search = query.size ? `?${query}` : "";
    window.history.replaceState(window.history.state, "", window.location.pathname + search + window.location.hash);
  }
  const candidate = fallback?.trim() ?? "";
  return isUnauthenticatedSocketUrl(candidate) ? candidate : "";
}

export function isUnauthenticatedSocketUrl(value: string): boolean {
  try {
    const url = new URL(value);
    return ["ws:", "wss:"].includes(url.protocol) && !url.username && !url.password && !url.hash
      && [...url.searchParams].every(([key, value]) => key === "mode" && value === "local");
  } catch {
    return false;
  }
}
