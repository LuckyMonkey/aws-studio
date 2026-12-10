import { timingSafeEqual } from "node:crypto";
import type { NextFunction, Request, Response } from "express";

/**
 * What stands between a browser and the studio's ability to write source.
 *
 * - `hostGuard` answers only requests addressed to this server by a loopback
 *   name, unless the operator explicitly lists an exact proxy host in
 *   STUDIO_ALLOWED_HOSTS. This keeps DNS rebinding blocked by default.
 * - `apiGuard` demands the per-process token, which only the page this server
 *   served can read, and for anything that changes state, either this server's
 *   own origin or an explicitly configured public origin forwarded by its proxy.
 */

export function studioAllowedHostnames(port: number): string[] {
  const allowed = new Set(["127.0.0.1", "localhost"]);
  const label = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;
  for (const raw of (process.env.STUDIO_ALLOWED_HOSTS ?? "").split(",")) {
    const value = raw.trim().toLowerCase();
    const match = /^([^:]+):([0-9]{1,5})$/.exec(value);
    if (!match || Number(match[2]) !== port) continue;
    const hostname = match[1]!;
    if (hostname.length > 253 || !hostname.split(".").every(part => label.test(part))) continue;
    allowed.add(hostname);
  }
  return [...allowed];
}

export function hostGuard(port: number) {
  const allowed = new Set(studioAllowedHostnames(port).map(hostname => `${hostname}:${port}`));
  return (request: Request, response: Response, next: NextFunction): void => {
    if (!allowed.has((request.headers.host ?? "").toLowerCase())) {
      response.status(421).type("text/plain").send("This server answers only to loopback hosts or explicitly configured proxy hosts.");
      return;
    }
    next();
  };
}

function equalTokens(expected: string, supplied: unknown): boolean {
  if (typeof supplied !== "string" || supplied.length !== expected.length) return false;
  const left = Buffer.from(expected), right = Buffer.from(supplied);
  return left.length === right.length && timingSafeEqual(left, right);
}

export function apiGuard(token: string, publicOrigins: readonly string[] = []) {
  const trustedOrigins = new Set(publicOrigins);
  return (request: Request, response: Response, next: NextFunction): void => {
    const supplied = request.get("x-studio-token") ?? (request.path === "/events" ? request.query.token : undefined);
    if (!equalTokens(token, supplied)) {
      response.status(401).json({ error: "Missing or wrong studio token. Reload the page the studio served." });
      return;
    }
    const origin = request.get("origin");
    if (request.method !== "GET" && origin !== `http://${request.headers.host}` && !trustedOrigins.has(origin ?? "")) {
      response.status(403).json({ error: "Changes are accepted only from the studio's own page." });
      return;
    }
    response.setHeader("Cache-Control", "no-store");
    next();
  };
}
