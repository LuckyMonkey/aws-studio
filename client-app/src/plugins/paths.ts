/** Base path the page is served under (`/` locally, `/aws-studio/` behind a proxy). */
export function basePath(): string {
  const base = (import.meta as { env?: { BASE_URL?: string } }).env?.BASE_URL ?? "/";
  return base.endsWith("/") ? base : `${base}/`;
}

/** A plugin asset path from the server (`plugin-files/...`) as a URL the page can load. */
export function assetUrl(relative: string): string {
  return /^(?:https?:)?\/\//.test(relative) ? relative : `${basePath()}${relative.replace(/^\/+/, "")}`;
}
