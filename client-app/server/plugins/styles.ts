import postcss, { type AtRule, type Declaration, type Root, type Rule } from "postcss";
import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";

/**
 * Plugin stylesheets, accepted and rewritten.
 *
 * scope "plugin": every selector is confined to `[data-studio-plugin="<id>"]`, the
 *   attribute on every container that holds the plugin's own UI. `:root`, `html` and
 *   `body` become that container. The plugin styles itself freely and reaches nothing else.
 * scope "studio": themes Studio itself, but only through its published surface:
 *   custom properties on `:root` (Studio's design tokens) and rules whose selectors
 *   target published `data-ui` names. Everything else is dropped with a warning.
 * Always: `@import` is dropped; `url()` may point only into the plugin's own assets.
 */

export interface StudioSurface {
  /** Custom properties declared by Studio's theme. */
  readonly tokens: ReadonlySet<string>;
  /** `data-ui` names used across Studio's components. */
  readonly dataUi: ReadonlySet<string>;
}

export interface CompiledStyles { readonly css: string; readonly warnings: readonly string[] }

const ASSET = /^(?:\.\/)?(?:assets\/)?([A-Za-z0-9._-]+(?:\/[A-Za-z0-9._-]+)*\.(?:svg|png|webp|jpe?g|woff2?))$/i;

export function compileStyles(plugin: string, sheets: readonly { readonly file: string; readonly scope: "plugin" | "studio"; readonly css: string }[], tokens: Readonly<Record<string, string>>, surface: StudioSurface, assetBase: string): CompiledStyles {
  const warnings: string[] = [];
  const scopeSelector = `[data-studio-plugin="${plugin}"]`;
  const out: string[] = [];
  for (const sheet of sheets) {
    let root: Root;
    try { root = postcss.parse(sheet.css, { from: sheet.file }); } catch (error) {
      warnings.push(`${sheet.file}: ${error instanceof Error ? error.message : String(error)}`);
      continue;
    }
    root.walkAtRules((rule: AtRule) => {
      if (rule.name === "import" || rule.name === "charset" || rule.name === "namespace") { warnings.push(`${sheet.file}: @${rule.name} removed.`); rule.remove(); }
    });
    root.walkDecls((declaration: Declaration) => {
      if (!/url\(/i.test(declaration.value)) return;
      let rejected = false;
      declaration.value = declaration.value.replace(/url\(\s*(['"]?)([^'")]*)\1\s*\)/gi, (_match, _quote: string, target: string) => {
        const asset = ASSET.exec(target.trim());
        if (!asset || target.includes("..")) { rejected = true; return "none"; }
        return `url("${assetBase}${asset[1]}")`;
      });
      if (rejected) { warnings.push(`${sheet.file}: a url() outside the plugin's assets was removed.`); declaration.remove(); }
    });
    root.walkRules((rule: Rule) => {
      const parent = rule.parent;
      if (parent && parent.type === "atrule" && /keyframes$/i.test((parent as AtRule).name)) return;
      if (sheet.scope === "plugin") {
        rule.selectors = rule.selectors.map(selector => scopePluginSelector(selector.trim(), scopeSelector));
        return;
      }
      const kept = rule.selectors.filter(selector => studioSelectorAllowed(selector.trim(), surface));
      if (kept.length !== rule.selectors.length) warnings.push(`${sheet.file}: selector(s) outside Studio's published surface removed: ${rule.selectors.filter(s => !kept.includes(s)).join(", ").slice(0, 200)}`);
      if (!kept.length) { rule.remove(); return; }
      rule.selectors = kept;
      if (kept.every(isTokenSelector)) {
        rule.walkDecls((declaration: Declaration) => {
          if (!declaration.prop.startsWith("--")) { warnings.push(`${sheet.file}: :root may only set custom properties (${declaration.prop} removed).`); declaration.remove(); }
          else if (!surface.tokens.has(declaration.prop) && !declaration.prop.startsWith(`--${plugin}-`)) { warnings.push(`${sheet.file}: ${declaration.prop} is not a Studio token.`); declaration.remove(); }
        });
      }
    });
    root.walkAtRules((rule: AtRule) => { if (rule.nodes && rule.nodes.length === 0) rule.remove(); });
    out.push(`/* ${plugin}: ${sheet.file} (${sheet.scope}) */\n${root.toString()}`);
  }
  const tokenLines = Object.entries(tokens).flatMap(([name, value]) => {
    if (!surface.tokens.has(name)) { warnings.push(`token ${name} is not a Studio token.`); return []; }
    return [`  ${name}: ${value};`];
  });
  if (tokenLines.length) out.push(`/* ${plugin}: tokens */\n:root {\n${tokenLines.join("\n")}\n}`);
  return { css: out.join("\n\n"), warnings };
}

function scopePluginSelector(selector: string, scope: string): string {
  if (selector.startsWith(scope)) return selector;
  const replaced = selector.replace(/^(?::root|html|body)(?=$|[\s.#[:>+~])/, scope);
  if (replaced !== selector) return replaced;
  // Theme switches on <html> stay meaningful: `[data-theme=dark] .x` -> `[data-theme=dark] <scope> .x`.
  const theme = /^((?:html|:root)?\[data-theme[^\]]*\])\s+(.*)$/.exec(selector);
  if (theme) return `${theme[1]} ${scope} ${theme[2]}`;
  return `${scope} ${selector}`;
}

/** `:root`, or `:root`/`html` under an explicit theme: rules that may only set Studio's tokens. */
function isTokenSelector(selector: string): boolean {
  return /^(?::root|html)(?:\[data-theme(?:=["']?(?:dark|light)["']?)?\])?$/.test(selector.trim());
}

function studioSelectorAllowed(selector: string, surface: StudioSurface): boolean {
  if (isTokenSelector(selector)) return true;
  // Must start at a published data-ui hook (optionally under a theme switch on <html>);
  // anything after it is inside that published element.
  const match = /^(?:(?::root|html)(?:\[data-theme[^\]]*\])?\s+)?\[data-ui(?:~|\*)?=["']?([^"'\]]+)["']?\](.*)$/.exec(selector);
  if (!match) return false;
  return match[1]!.split(/\s+/).every(name => surface.dataUi.has(name));
}

/** Read Studio's published styling surface from its own source, once at start. */
export function readStudioSurface(studioRoot: string): StudioSurface {
  const tokens = new Set<string>();
  const dataUi = new Set<string>();
  const stylesDir = path.join(studioRoot, "src", "styles");
  for (const file of safeList(stylesDir)) {
    if (!file.endsWith(".css")) continue;
    const css = readFileSync(path.join(stylesDir, file), "utf8");
    for (const match of css.matchAll(/(?:^|[\s;{])(--[A-Za-z0-9-]+)\s*:/g)) tokens.add(match[1]!);
  }
  const walk = (dir: string) => {
    for (const name of safeList(dir)) {
      const full = path.join(dir, name);
      if (statSync(full).isDirectory()) { walk(full); continue; }
      if (!/\.(tsx?|css)$/.test(name)) continue;
      const source = readFileSync(full, "utf8");
      for (const match of source.matchAll(/data-ui=["{`]?"?([a-z0-9 -]+)["`}]?/g)) for (const value of match[1]!.split(/\s+/)) if (value) dataUi.add(value);
      for (const match of source.matchAll(/dataset\.ui\s*=\s*"([a-z0-9 -]+)"/g)) for (const value of match[1]!.split(/\s+/)) if (value) dataUi.add(value);
    }
  };
  walk(path.join(studioRoot, "src"));
  return { tokens, dataUi };
}

function safeList(dir: string): string[] {
  try { return readdirSync(dir); } catch { return []; }
}
