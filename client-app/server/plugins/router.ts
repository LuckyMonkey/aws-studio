import express, { type Request, type Response } from "express";
import type { Mode, ModeModel } from "../../shared/model";
import type { PluginRuntime } from "./runtime";

/**
 * The plugin HTTP surface. Two parts:
 *
 * - `pluginApiRouter`, mounted under the token-guarded `/api/plugins`: listing,
 *   enable/disable (a Studio setting, not a plugin power), presentation, chrome,
 *   inspector sections, pages, IAM findings.
 * - `pluginFilesRouter`, mounted at `/plugin-files` beside the page: a plugin's
 *   rewritten stylesheet and its assets. Static and read-only, so stylesheets and
 *   images can load without the API token.
 */

type Send = (response: Response, work: () => unknown) => void;

const headerNames = ["x-fridge-user", "x-fridge-name", "x-fridge-id", "x-fridge-groups"];

/** Request headers a plugin might be allowed to read; the runtime filters by manifest. */
function requestHeaders(request: Request): Record<string, string | undefined> {
  const out: Record<string, string | undefined> = {};
  for (const [name, value] of Object.entries(request.headers)) {
    if (name === "cookie" || name === "authorization" || name === "x-studio-token") continue;
    out[name] = Array.isArray(value) ? value.join(",") : value;
  }
  for (const name of headerNames) out[name] ??= undefined;
  return out;
}

const modeOf = (value: unknown): Mode => value === "prod" ? "prod" : "dev";

export function pluginApiRouter(runtime: PluginRuntime, send: Send, model: (mode: Mode) => ModeModel | undefined, changed: (detail: Record<string, unknown>) => void, revision: () => string = () => "") {
  const router = express.Router();
  router.get("/", (_request, response) => send(response, () => runtime.list()));
  router.post("/reload", (_request, response) => send(response, () => { runtime.reload(); changed({ reason: "reload" }); return runtime.list(); }));
  router.get("/presentation", (request, response) => send(response, () => {
    const mode = modeOf(request.query.mode);
    return runtime.presentation(mode, typeof request.query.lens === "string" ? request.query.lens : "application", model(mode), revision());
  }));
  router.get("/chrome", (request, response) => send(response, () => runtime.chrome(requestHeaders(request))));
  router.post("/inspector", (request, response) => send(response, () => {
    const body = request.body ?? {};
    if (typeof body.ref !== "string" || body.ref.length > 300) throw Object.assign(new Error("ref is required."), { status: 400 });
    const mode = modeOf(body.mode);
    return runtime.inspector({ ref: body.ref, kind: String(body.kind ?? "").slice(0, 40), mode, lens: String(body.lens ?? "application").slice(0, 120) }, requestHeaders(request), model(mode));
  }));
  router.post("/iam", (request, response) => send(response, () => runtime.iamAnalyze(request.body?.statements ?? [])));
  const where = (body: Record<string, unknown>) => ({
    ...(typeof body.ref === "string" && body.ref.length <= 300 ? { ref: body.ref } : {}),
    mode: modeOf(body.mode), lens: String(body.lens ?? "application").slice(0, 120), pathname: String(body.pathname ?? "/").slice(0, 200),
  });
  router.post("/sightline", (request, response) => send(response, () => { const input = where(request.body ?? {}); return runtime.sightline(input, model(input.mode)); }));
  router.post("/here", (request, response) => send(response, () => { const input = where(request.body ?? {}); return runtime.here(input, requestHeaders(request), model(input.mode)); }));
  router.get("/:id/pages/:page", (request, response) => send(response, () => {
    const params = Object.fromEntries(Object.entries(request.query).flatMap(([key, value]) => typeof value === "string" ? [[key.slice(0, 40), value.slice(0, 200)]] : []).slice(0, 20));
    return runtime.page(String(request.params.id), String(request.params.page), params, requestHeaders(request));
  }));
  router.post("/:id", (request, response) => send(response, () => {
    if (typeof request.body?.enabled !== "boolean") throw Object.assign(new Error("enabled must be a boolean."), { status: 400 });
    const info = runtime.setEnabled(String(request.params.id), request.body.enabled);
    changed({ reason: "toggle", plugin: info.id, enabled: info.enabled });
    return info;
  }));
  return router;
}

/**
 * fridge.run's console posts lines here (POST /console, beside the page). Same rules as go's console endpoints:
 * the X-Fridge-Console header (a cross-site form cannot send it), same origin, and a signed-in fridge.run identity
 * from the front door. Answers are typed CLI results; nothing is executed.
 */
export function pluginConsoleRouter(runtime: PluginRuntime, model: (mode: Mode) => ModeModel | undefined, origins: () => readonly string[]) {
  const router = express.Router();
  router.post("/", express.json({ limit: "16kb" }), async (request, response) => {
    const json = (status: number, body: unknown) => { response.status(status).type("application/json").set("cache-control", "no-store").set("x-content-type-options", "nosniff").send(JSON.stringify(body)); };
    const origin = request.get("origin");
    if (request.get("x-fridge-console") !== "1" || (origin && !origins().includes(origin)) || !request.get("x-fridge-user")) {
      json(403, { kind: "error", text: "Not a console request." }); return;
    }
    const body = (request.body ?? {}) as Record<string, unknown>;
    const s = (key: string, limit: number) => typeof body[key] === "string" ? (body[key] as string).slice(0, limit) : "";
    const lens = (() => { try { return new URL(s("route", 400), "https://x").searchParams.get("lens") ?? "application"; } catch { return "application"; } })();
    try {
      const result = await runtime.console({ line: s("line", 500), cwd: s("cwd", 300) || "/", route: s("route", 300), object: s("object", 200), lens, mode: "dev" }, requestHeaders(request), model("dev"));
      json(200, result);
    } catch (error) {
      json(200, { kind: "error", text: error instanceof Error ? error.message : String(error) });
    }
  });
  return router;
}

export function pluginFilesRouter(runtime: PluginRuntime) {
  const router = express.Router();
  router.get("/:id/styles.css", (request, response) => {
    const css = runtime.stylesheet(String(request.params.id));
    if (css === undefined) { response.status(404).type("text/plain").send("No stylesheet."); return; }
    response.type("text/css").set("cache-control", "no-cache").set("x-content-type-options", "nosniff").send(css);
  });
  router.get(/^\/([a-z][a-z0-9-]{1,40})\/assets\/(.+)$/, (request, response) => {
    const params = request.params as unknown as Record<string, string>;
    const file = runtime.asset(params[0]!, params[1]!);
    if (!file) { response.status(404).type("text/plain").send("No such asset."); return; }
    response.set("cache-control", "no-cache").set("x-content-type-options", "nosniff").set("content-security-policy", "default-src 'none'; style-src 'unsafe-inline'").sendFile(file);
  });
  return router;
}
