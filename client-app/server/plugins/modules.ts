import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";

/**
 * Built-in modules that can be switched off.
 *
 * `application`: Studio's own view of the repository it runs in (evaluating the
 * framework app in both modes and indexing its source with the TypeScript
 * compiler). It is the heaviest part of Studio. Off, Studio publishes an empty,
 * valid application and plugin lenses carry the map; evaluators and naming
 * workers are stopped and their memory released.
 *
 * Default comes from `STUDIO_APPLICATION` (`on` unless `off`); a choice made in
 * the Plugins drawer is kept in the plugin state directory and wins.
 */
export interface ModuleState { readonly application: boolean }

export class StudioModules {
  private readonly file: string;
  private state: ModuleState;

  constructor(stateDir: string, env: Readonly<Record<string, string | undefined>> = process.env) {
    this.file = path.join(stateDir, "modules.json");
    const fallback: ModuleState = { application: env.STUDIO_APPLICATION !== "off" };
    try {
      const raw = JSON.parse(readFileSync(this.file, "utf8")) as Partial<ModuleState>;
      this.state = { application: typeof raw.application === "boolean" ? raw.application : fallback.application };
    } catch {
      this.state = fallback;
    }
  }

  get application(): boolean { return this.state.application; }

  read(): ModuleState { return this.state; }

  set(next: Partial<ModuleState>): ModuleState {
    this.state = { ...this.state, ...(typeof next.application === "boolean" ? { application: next.application } : {}) };
    mkdirSync(path.dirname(this.file), { recursive: true });
    writeFileSync(this.file, `${JSON.stringify(this.state, null, 2)}\n`, { mode: 0o600 });
    return this.state;
  }
}
