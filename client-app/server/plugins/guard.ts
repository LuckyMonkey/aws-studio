import type { NextFunction, Request, Response } from "express";

/**
 * Defence in depth for the read-only rule.
 *
 * Plugin entities never enter the snapshot, so the edit, plan, apply and deploy
 * services cannot normally see them. This guard also refuses any changing request
 * whose body names one (`<plugin-id>:...`), so a stale page or a hand-made request
 * cannot route a plugin's observation into a write.
 */
export function rejectObservedRefs(pluginIds: () => ReadonlySet<string>) {
  return (request: Request, response: Response, next: NextFunction): void => {
    if (request.method === "GET" || request.path === "/plugins" || request.path.startsWith("/plugins/")) { next(); return; }
    const ids = pluginIds();
    if (!ids.size || request.body === undefined) { next(); return; }
    const found = findObservedRef(request.body, ids, 0);
    if (found) {
      response.status(409).json({ error: `${found} was contributed by a plugin. Plugins are read-only: their entities cannot be edited, planned, applied or deployed.` });
      return;
    }
    next();
  };
}

export function findObservedRef(value: unknown, ids: ReadonlySet<string>, depth: number): string | undefined {
  if (depth > 32) return undefined;
  if (typeof value === "string") {
    const colon = value.indexOf(":");
    if (colon > 1 && colon < 42 && !/\s/.test(value) && ids.has(value.slice(0, colon))) return value;
    return undefined;
  }
  if (Array.isArray(value)) {
    for (const item of value) { const found = findObservedRef(item, ids, depth + 1); if (found) return found; }
    return undefined;
  }
  if (value && typeof value === "object") {
    for (const item of Object.values(value)) { const found = findObservedRef(item, ids, depth + 1); if (found) return found; }
  }
  return undefined;
}
