import assert from "node:assert/strict";
import test from "node:test";
import { applyPresentation } from "../src/plugins/apply";
import { convertFragment, EMPTY_OBSERVED, type Presentation } from "../shared/plugins";
import type { ModeModel } from "../shared/model";

const application = {
  mode: "dev", status: "ok", fields: {}, diagnostics: [], evaluatedInMs: 0, workflows: [],
  targets: [{ ref: "lambda:api", kind: "lambda", role: "http", id: "api", title: "/api" }],
  routes: [{ id: "route:http:/api", kind: "http", path: "/api", auth: false, target: "lambda:api", origin: "x" }],
  resources: [], edges: [],
} as unknown as ModeModel;

const presentation = (overrides: Partial<Presentation>): Presentation => ({
  mode: "dev", lens: "application", lenses: [], overlays: EMPTY_OBSERVED, diagnostics: [], decorations: {}, legend: [], failures: [], ...overrides,
});

test("an overlay adds observed entities and leaves the application intact", () => {
  const overlays = convertFragment("probe", { targets: [{ id: "db", title: "Database" }] });
  const out = applyPresentation(application, presentation({ overlays }));
  assert.deepEqual(out.targets.map(target => target.ref), ["lambda:api", "probe:db"]);
  assert.equal(application.targets.length, 1, "input model is not mutated");
});

test("a lens replaces what is shown, and switching back restores the application", () => {
  const lensModel = convertFragment("whale-runtime", { targets: [{ id: "caddy", title: "Caddy" }] }, "runtime");
  const out = applyPresentation(application, presentation({ lens: "whale-runtime/runtime", lensModel }));
  assert.deepEqual(out.targets.map(target => target.ref), ["whale-runtime:caddy"]);
  assert.deepEqual(out.routes, []);
  assert.deepEqual(applyPresentation(application, undefined), application);
});

test("decorations dress observed targets (label, artwork) under the page's base path", () => {
  const lensModel = convertFragment("whale-runtime", { targets: [{ id: "caddy", title: "Caddy" }] }, "runtime");
  const out = applyPresentation(application, presentation({ lensModel, decorations: { "whale-runtime:caddy": { plugin: "whale-runtime", label: "🛡️ Caddy", artwork: "plugin-files/whale-runtime/assets/edge.svg" } } }));
  assert.equal(out.targets[0]?.title, "🛡️ Caddy");
  assert.match(out.targets[0]?.artwork?.url ?? "", /plugin-files\/whale-runtime\/assets\/edge\.svg$/);
});
