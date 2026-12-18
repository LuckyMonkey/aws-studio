import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import path from "node:path";
import { createInterface } from "node:readline/promises";
import selection from "../../scripts/starters.json";
import { readStarterFiles } from "../../scripts/test-project-source.mjs";
import { projectProtocol, releaseIsOlder, stableVersion } from "../../scripts/release-compatibility";
import { createStudioProject, defaultStarterFiles, projectDestination, type StarterSource } from "./project-create";
import { IncompatibleProjectError } from "./project-errors";
import { studioInstallation, studioRelease } from "./project-release";

interface Starter {
  id: string;
  name: string;
  description: string;
  directory: string;
  minimumStudio: string;
  protocol: number;
}
interface Choice extends Pick<Starter, "name" | "description">, StarterSource {}

export function compatibleStarters(data: unknown): Starter[] {
  const entries = (data as { starters?: Starter[] } | null)?.starters;
  const invalid = () => new IncompatibleProjectError("Invalid AWS Studio starter catalog.");
  if (!Array.isArray(entries)) throw invalid();
  const ids = new Set<string>(), directories = new Set<string>();
  const slug = (value: unknown) => typeof value === "string" && /^[a-z][a-z0-9-]*$/.test(value);
  const label = (value: unknown) => typeof value === "string" && value.trim() && !/[\x00-\x1f\x7f-\x9f]/.test(value);
  for (const item of entries) {
    if (!item || !slug(item.id) || !slug(item.directory) || ids.has(item.id) || directories.has(item.directory)
      || !label(item.name) || !label(item.description) || typeof item.minimumStudio !== "string"
      || !stableVersion.test(item.minimumStudio) || !Number.isSafeInteger(item.protocol)) throw invalid();
    ids.add(item.id);
    directories.add(item.directory);
  }
  return entries.filter(item => item.protocol === projectProtocol && !releaseIsOlder(studioRelease, item.minimumStudio));
}

export function catalogChoices(root: string, commit: string): Choice[] {
  // Both the index and the app are read from a single Git object, even if main moves.
  const raw = execFileSync("git", ["--no-replace-objects", "-C", root, "show", commit + ":starters.json"], {
    encoding: "utf8", maxBuffer: 256 * 1024, windowsHide: true,
  });
  return compatibleStarters(JSON.parse(raw)).map(item => ({
    ...item, commit, app: item.directory, files: () => readStarterFiles({ root, commit, app: item.directory }),
  }));
}

function loadChoices(root: string): Choice[] {
  if (process.env.npm_config_offline !== "true") {
    let commit: string | undefined;
    try {
      const env = { ...process.env, GIT_TERMINAL_PROMPT: "0" };
      execFileSync("git", ["clone", "--bare", "--depth=1", "--no-tags", "--branch=main", "--", selection.repository, root], {
        env, stdio: "ignore", timeout: 30000, windowsHide: true,
      });
      commit = execFileSync("git", ["-C", root, "rev-parse", "--verify", "HEAD^{commit}"], { encoding: "utf8" }).trim();
    } catch {
      process.stderr.write("Could not reach the public starter repository. Check Git and your connection.\n");
    }
    if (commit) {
      const choices = catalogChoices(root, commit);
      if (choices.length) {
        process.stderr.write("Starter catalog " + selection.repository + " @ " + commit.slice(0, 12) + "\n");
        return choices;
      }
      process.stderr.write("No compatible apps in the live catalog.\n");
    }
  }
  let files: ReturnType<typeof defaultStarterFiles>;
  try { files = defaultStarterFiles(); }
  catch (error) {
    throw new IncompatibleProjectError("No offline starter available. Reconnect or use the Studio distribution. " + String(error));
  }
  return [{ ...selection, name: selection.app + " (offline)", description: "Pinned starter included with Studio.", files: () => files }];
}

type Ask = (prompt: string) => Promise<string>;

/** A path from --create-project: the picker asks only which starter to use. */
export interface RequestedDestination {
  readonly directory: string;
  readonly name?: string;
}

export async function promptForStarter(choices: Choice[], ask: Ask, cwd: string, requested?: RequestedDestination) {
  const write = (message: string) => process.stderr.write(message + "\n");
  write("\nChoose a starter project\n");
  choices.forEach((choice, index) => write("  " + (index + 1) + ". " + choice.name + "\n     " + choice.description));
  let selected: Choice | undefined;
  while (!selected) {
    const number = (await ask("\nStarter number [1]  ")).trim() || "1";
    if (/^[1-9]\d*$/.test(number)) selected = choices[Number(number) - 1];
    if (!selected) write("Choose a number from the list.");
  }
  if (requested) {
    const { target, name } = projectDestination(requested.directory, requested.name);
    const answer = (await ask("Create " + target + " and run its npm install scripts? [Y/n]  ")).trim();
    if (!/^(?:y|yes)?$/i.test(answer)) return;
    return { target, name, selected };
  }
  const parent = path.dirname(studioInstallation);
  for (;;) {
    const name = (await ask("Project name [my-app]  ")).trim() || "my-app";
    if (!/^[a-z][a-z0-9-]{0,58}$/.test(name) || name.endsWith("-")) {
      write("Use up to 59 lowercase letters, numbers or hyphens. Start with a letter and end with a letter or number.");
      continue;
    }
    const input = (await ask("Install in [" + parent + "]  ")).trim() || parent;
    const base = input === "~" || input.startsWith("~/") ? path.resolve(homedir(), input.slice(2)) : path.resolve(cwd, input);
    let target: string;
    try { target = projectDestination(path.join(base, name), name).target; }
    catch (error) {
      write((error as NodeJS.ErrnoException).code === "ENOENT" ? "Choose an existing parent directory." : String(error));
      continue;
    }
    const answer = (await ask("Create " + target + " and run its npm install scripts? [Y/n]  ")).trim();
    if (!/^(?:y|yes)?$/i.test(answer)) return;
    return { target, name, selected };
  }
}

export async function pickStarter(requested?: RequestedDestination): Promise<string | undefined> {
  // Reject an occupied or invalid path before contacting the catalog.
  if (requested) projectDestination(requested.directory, requested.name);
  process.stderr.write("\nAWS Studio " + studioRelease + "\nLoading starter projects…\n");
  const scratch = mkdtempSync(path.join(tmpdir(), "studio-catalog-"));
  try {
    const choices = loadChoices(path.join(scratch, "catalog"));
    const terminal = createInterface({ input: process.stdin, output: process.stderr });
    const cancel = new AbortController();
    terminal.on("SIGINT", () => cancel.abort());
    terminal.on("close", () => cancel.abort());
    let result;
    try {
      const cwd = process.env.npm_lifecycle_event === "studio" && process.env.INIT_CWD || process.cwd();
      result = await promptForStarter(choices, prompt => terminal.question(prompt, { signal: cancel.signal }), cwd, requested);
    } catch (error) {
      if (!cancel.signal.aborted) throw error;
    } finally { terminal.close(); }
    if (!result) {
      process.stderr.write("\nCancelled. No project created.\n");
      return;
    }
    return await createStudioProject(result.target, result.name, result.selected);
  } finally {
    rmSync(scratch, { recursive: true, force: true, maxRetries: 5 });
  }
}
