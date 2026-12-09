import { readFileSync } from "node:fs";
import { githubUserReposUrl, pluginVariable, type SourceSpec } from "./manifest";

/**
 * Data a plugin reads, fetched by the host. GET only, from origins the operator
 * allows (`STUDIO_PLUGIN_ORIGINS`), bounded in size and time, cached for the
 * source's refresh period. Secrets are added here and never reach Lua.
 */

export interface SourceValue {
  readonly ok: boolean;
  readonly data?: unknown;
  readonly error?: string;
  readonly fetchedAt: number;
}

export type Environment = Readonly<Record<string, string | undefined>>;

export class SourceCache {
  private readonly entries = new Map<string, { at: number; value: SourceValue; pending?: Promise<SourceValue> }>();

  constructor(private readonly env: Environment = process.env, private readonly fetcher: typeof fetch = fetch) {}

  allowedOrigins(): Set<string> {
    return new Set((this.env.STUDIO_PLUGIN_ORIGINS ?? "").split(",").map(value => value.trim().replace(/\/$/, "")).filter(Boolean));
  }

  /** Resolve `${NAME}` from `STUDIO_PLUGIN_<ID>_<NAME>`; an unset variable leaves the source unconfigured. */
  resolveUrl(plugin: string, spec: SourceSpec): string {
    const url = spec.url.replace(/\$\{([A-Z][A-Z0-9_]{0,40})\}/g, (_match, name: string) => {
      const value = this.env[pluginVariable(plugin, name)];
      if (!value) throw new Error(`${pluginVariable(plugin, name)} is not set.`);
      return value.replace(/\/$/, "");
    });
    let parsed: URL;
    try { parsed = new URL(url); } catch { throw new Error(`source ${spec.name} has an invalid URL.`); }
    if (parsed.protocol !== "https:" && parsed.protocol !== "http:") throw new Error(`source ${spec.name} must use http or https.`);
    if (parsed.username || parsed.password) throw new Error(`source ${spec.name} may not carry credentials in its URL.`);
    if (!this.allowedOrigins().has(parsed.origin)) throw new Error(`origin ${parsed.origin} is not in STUDIO_PLUGIN_ORIGINS.`);
    return parsed.toString();
  }

  private secret(plugin: string, name: string): string {
    const direct = this.env[pluginVariable(plugin, name)];
    if (direct) return direct.trim();
    const file = this.env[`${pluginVariable(plugin, name)}_FILE`];
    if (file) { try { return readFileSync(file, "utf8").trim(); } catch { /* reported below */ } }
    throw new Error(`${pluginVariable(plugin, name)} (or a readable _FILE) is not set.`);
  }

  async read(plugin: string, spec: SourceSpec, now = Date.now()): Promise<SourceValue> {
    const key = `${plugin}\u0000${spec.name}`;
    const entry = this.entries.get(key);
    // A failure is retried after 10 s; a success is kept for the source's refresh period.
    const keep = entry && !entry.value.ok ? Math.min(10, spec.refreshSeconds) : spec.refreshSeconds;
    if (entry && now - entry.at < keep * 1000) return entry.value;
    if (entry?.pending) return entry.pending;
    const pending = this.fetch(plugin, spec).then(value => {
      this.entries.set(key, { at: Date.now(), value });
      return value;
    });
    this.entries.set(key, { at: entry?.at ?? 0, value: entry?.value ?? { ok: false, error: "loading", fetchedAt: 0 }, pending });
    return pending;
  }

  /** Revision of a plugin's sources: changes whenever any of them was refetched. */
  revision(plugin: string): string {
    return [...this.entries.entries()].filter(([key]) => key.startsWith(`${plugin}\u0000`)).map(([key, entry]) => `${key}@${entry.value.fetchedAt}`).sort().join("|");
  }

  private async fetch(plugin: string, spec: SourceSpec): Promise<SourceValue> {
    const fetchedAt = Date.now();
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), spec.timeoutMs);
    try {
      const url = this.resolveUrl(plugin, spec);
      const headers: Record<string, string> = { accept: "application/json", ...spec.headers };
      for (const [header, name] of Object.entries(spec.secretHeaders)) {
        const secret = this.secret(plugin, name);
        if (header === "authorization") {
          if (!githubUserReposUrl(url)) throw new Error("Authorization credentials are allowed only for the GitHub /user/repos API.");
          if (!/^[A-Za-z0-9_-]{20,256}$/.test(secret)) throw new Error("The GitHub credential must be a token containing 20–256 letters, digits, underscores or hyphens.");
          headers[header] = `Bearer ${secret}`;
        } else headers[header] = secret;
      }
      const response = await this.fetcher(url, { method: "GET", headers, signal: controller.signal, redirect: "error" });
      if (!response.ok) return { ok: false, error: `HTTP ${response.status}`, fetchedAt };
      const declared = Number(response.headers.get("content-length") ?? "0");
      if (declared > spec.maxBytes) return { ok: false, error: "response too large", fetchedAt };
      const body = await response.arrayBuffer();
      if (body.byteLength > spec.maxBytes) return { ok: false, error: "response too large", fetchedAt };
      try {
        return { ok: true, data: JSON.parse(Buffer.from(body).toString("utf8")), fetchedAt };
      } catch {
        return { ok: false, error: "response was not JSON", fetchedAt };
      }
    } catch (error) {
      const message = error instanceof Error ? (error.name === "AbortError" ? "timed out" : error.message) : String(error);
      return { ok: false, error: message, fetchedAt };
    } finally {
      clearTimeout(timer);
    }
  }
}
