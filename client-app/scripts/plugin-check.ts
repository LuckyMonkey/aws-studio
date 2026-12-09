/**
 * Run a plugin folder's hooks against saved source data, without a Studio server.
 *
 *   npx tsx framework-studio/scripts/plugin-check.ts <plugins-dir> [--source <plugin>.<name>=<file.json>] [--request header=value]
 *
 * Prints, per plugin: load status and problems, every lens with its target/route/
 * edge counts, decorations, diagnostics, chrome (toolbar, pages, identity,
 * identity providers) and any hook failures. Exit code 1 if anything failed.
 */
import { readFileSync, mkdtempSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { PluginRuntime } from "../server/plugins/runtime";
import { readStudioSurface } from "../server/plugins/styles";
import type { ModeModel } from "../shared/model";
import type { Block } from "../shared/plugins";

const args = process.argv.slice(2);
const dir = args.find(arg => !arg.startsWith("--") && !args[args.indexOf(arg) - 1]?.startsWith("--"));
if (!dir) { process.stderr.write("usage: plugin-check.ts <plugins-dir> [--source plugin.name=file.json] [--request header=value]\n"); process.exit(2); }
const fixtures = new Map<string, unknown>();
const request: Record<string, string> = {};
for (let i = 0; i < args.length; i++) {
  if (args[i] === "--source") { const [key, file] = args[++i]!.split("="); fixtures.set(key!, JSON.parse(readFileSync(file!, "utf8"))); }
  if (args[i] === "--request") { const [key, value] = args[++i]!.split("="); request[key!.toLowerCase()] = value ?? ""; }
}
const env: Record<string, string> = { STUDIO_PLUGIN_ORIGINS: "http://fixture.invalid" };
for (const key of fixtures.keys()) {
  const [plugin, name] = key.split(".");
  const prefix = `STUDIO_PLUGIN_${plugin!.toUpperCase().replace(/-/g, "_")}`;
  env[`${prefix}_ORIGIN`] = "http://fixture.invalid";
  env[`${prefix}_TOKEN`] = "fixture";
  void name;
}
// A fixture answers any fixture URL whose path names its source (e.g. .../api/census for "census").
const fetcher = (async (url: string) => {
  const match = [...fixtures.entries()].find(([key]) => url.includes(key.split(".")[1]!));
  return match ? new Response(JSON.stringify(match[1])) : new Response("{}", { status: 404 });
}) as unknown as typeof fetch;

const runtime = new PluginRuntime({
  dirs: [path.resolve(dir)], stateDir: mkdtempSync(path.join(os.tmpdir(), "plugin-check-")),
  surface: readStudioSurface(path.resolve(__dirname, "..")), basePath: "/", env, fetcher,
});
const empty = { mode: "dev", status: "ok", targets: [], routes: [], resources: [], edges: [], workflows: [], fields: {}, diagnostics: [], evaluatedInMs: 0 } as unknown as ModeModel;
let failed = false;
const out = (line: string) => process.stdout.write(`${line}\n`);
(async () => {
  for (const info of runtime.list()) {
    out(`\n== ${info.id} ${info.version}: ${info.status} [${info.hooks.join(", ")}]${info.stylesheet ? " +styles" : ""}`);
    for (const problem of info.problems) { out(`   ! ${problem}`); if (info.status === "failed") failed = true; }
    if (!info.enabled && info.status !== "failed") runtime.setEnabled(info.id, true);
  }
  const lenses = await runtime.lenses();
  for (const lens of [{ plugin: "", id: "application" }, ...lenses]) {
    const key = lens.plugin ? `${lens.plugin}/${lens.id}` : "application";
    const p = await runtime.presentation("dev", key, empty);
    const model = p.lensModel;
    out(`\n-- lens ${key}: ${model ? `${model.targets.length} targets, ${model.routes.length} routes, ${model.edges.length} edges, ${model.sections.length} sections` : "application"}; overlays ${p.overlays.targets.length}; decorations ${Object.keys(p.decorations).length}; diagnostics ${p.diagnostics.length}; legend ${p.legend.length}`);
    for (const section of model?.sections ?? []) out(`   [${section.title}] ${model!.targets.filter(target => target.section === section.title).length}`);
    for (const diagnostic of p.diagnostics.slice(0, 10)) out(`   ${diagnostic.severity}: ${diagnostic.message}`);
    for (const failure of p.failures) { out(`   ✖ ${failure.plugin}.${failure.hook}: ${failure.message}`); failed = true; }
    const first = model?.targets[0];
    if (first) {
      const inspector = await runtime.inspector({ ref: first.ref, kind: "target", mode: "dev", lens: key }, request);
      out(`   inspector(${first.ref}): ${inspector.sections.map(section => `${section.plugin}:${section.title}`).join(", ") || "none"}`);
      for (const failure of inspector.failures) { out(`   ✖ ${failure.plugin}.${failure.hook}: ${failure.message}`); failed = true; }
    }
  }
  const chrome = await runtime.chrome(request);
  out(`\n-- chrome: toolbar ${chrome.toolbar.map(item => item.type === "link" ? item.text : item.type).join(", ") || "none"}; pages ${chrome.pages.map(page => `${page.plugin}/${page.id}`).join(", ") || "none"}; commands ${chrome.commands.length}; identity ${chrome.identity ? `${chrome.identity.name} [${chrome.identity.groups.join(",")}]` : "none"}; identity providers ${chrome.identityProviders.map(provider => provider.title).join(", ") || "none"}`);
  if (chrome.coding.length) {
    const graphs = (blocks: readonly Block[]): number => blocks.reduce((sum, block) => sum + (block.type === "graph" ? 1 : block.type === "group" ? graphs(block.blocks) : 0), 0);
    out(`-- coding: ${chrome.coding.map(section => `${section.plugin}/${section.id} (${section.blocks.length} blocks, ${graphs(section.blocks)} graphs)`).join(", ")}`);
  }
  for (const page of chrome.pages) {
    const blocks = await runtime.page(page.plugin, page.id, {}, request);
    out(`   page ${page.plugin}/${page.id}: ${blocks.length} blocks`);
  }
  for (const failure of chrome.failures) { out(`   ✖ ${failure.plugin}.${failure.hook}: ${failure.message}`); failed = true; }
  if (runtime.list().some(info => info.enabled && info.hooks.includes("console"))) {
    for (const line of ["help", "ls", "find caddy", "trace law:negligence", "cat studio:store:law-db", "nonsense-word"]) {
      const answer = await runtime.console({ line, cwd: "/", route: "/aws-studio/", object: "", lens: "application", mode: "dev" }, request, empty);
      const size = answer.kind === "text" ? answer.lines.length : answer.kind === "table" ? answer.rows.length : answer.kind === "objects" ? answer.items.length : answer.kind === "object" ? answer.fields.length : 1;
      out(`   console "${line}": ${answer.kind} (${size})`);
      if (answer.kind === "error" && line !== "nonsense-word" && /could not answer/.test(answer.text)) failed = true;
    }
    const here = await runtime.here({ ref: "whale-runtime:fridge-caddy", mode: "dev", lens: "whale-runtime/runtime", pathname: "/" }, request, empty);
    out(`   here: ${here.title ?? "(no title)"} ${JSON.stringify(here.meta)}`);
    const sight = await runtime.sightline({ ref: "whale-runtime:fridge-caddy", mode: "dev", lens: "whale-runtime/runtime", pathname: "/" }, empty);
    out(`   sightline: ${sight.map(item => `${item.plugin}(${JSON.stringify(item.record).length} chars)`).join(", ") || "none"}`);
  }
  for (const info of runtime.list()) {
    const css = runtime.stylesheet(info.id);
    if (css) out(`\n-- ${info.id} stylesheet: ${css.length} bytes after rewriting`);
  }
  process.exit(failed ? 1 : 0);
})();
