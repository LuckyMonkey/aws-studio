import { execFileSync } from "node:child_process";
import { closeSync, lstatSync, readdirSync, realpathSync, unlinkSync } from "node:fs";
import path from "node:path";
import { ensurePrivateDirectory, openPrivateFileSync } from "aws-studio/cli/private-files";
import { dependencyRoots } from "aws-studio/source/workspace";
import { readFrameworkArchive } from "../../scripts/framework-archive";
import { IncompatibleProjectError } from "./project-errors";
import { assertProjectReleaseLock, assertSupportedProjectRelease, readProjectRelease, resolveProjectInstallation } from "./project-release";
import { prepareProjectRuntime, projectRuntime, projectRuntimeEnvironment } from "./project-runtime";

function empty(directory: string): boolean {
  const info = lstatSync(directory, { throwIfNoEntry: false });
  return !info || (info.isDirectory() && readdirSync(directory).length === 0);
}

/** Validate the framework as data before npm can run any lifecycle scripts. */
export function inspectInstall(root: string) {
  const pin = readProjectRelease(root);
  if (!pin?.spec.startsWith("file:")) {
    throw new IncompatibleProjectError("Automatic setup requires a pinned local framework archive. Install this project's dependencies manually.");
  }
  const integrity = assertProjectReleaseLock(root, pin);
  const file = path.join(root, pin.spec.slice(5));
  if (realpathSync(file) !== file) throw new IncompatibleProjectError("The framework archive must be a physical file in this project.");
  const archive = readFrameworkArchive(file);
  if (archive.integrity !== integrity || archive.manifest?.name !== "aws-studio" || archive.manifest.version !== pin.version) {
    throw new IncompatibleProjectError("The framework archive does not match the project's locked version and integrity.");
  }
  assertSupportedProjectRelease(pin, archive.manifest.studioCompatibility);
  return archive.manifest.engines;
}

export async function installProjectDependencies(root: string): Promise<void> {
  const engines = inspectInstall(root);
  const runtime = await prepareProjectRuntime(root, { installedFramework: false, archiveEngines: engines });
  const env = projectRuntimeEnvironment(runtime);
  for (const key of Object.keys(env)) {
    if (/^(?:npm_config_(?:workspace|workspaces|include_workspace_root|prefix|global)|INIT_CWD|FRAMEWORK_REPOSITORY_ROOT|FRAMEWORK_INPUTS_FILE)$/i.test(key)) delete env[key];
  }
  process.stderr.write("Installing locked project dependencies and running project setup…\n");
  try {
    execFileSync(runtime.node, [runtime.npm, "ci", "--include=dev", "--no-audit", "--no-fund"], {
      cwd: root, env, stdio: ["ignore", 2, 2], windowsHide: true,
    });
  } catch {
    throw new IncompatibleProjectError("Project setup failed. Check the npm output above and run npm ci in the project before reopening it.");
  }
  resolveProjectInstallation(root);
  projectRuntime(root);
}

/** Only explicit launches may opt into a first install. Never repair a populated tree here. */
export async function installIfMissing(root: string, checkJournal: () => void): Promise<void> {
  const modules = path.join(root, "node_modules");
  const directory = path.join(root, ".cache/framework-studio");
  const lock = path.join(directory, "first-install.lock");
  const busy = () => new IncompatibleProjectError("Project setup is in progress. If it was interrupted, inspect " + lock + " before retrying.");
  if (lstatSync(lock, { throwIfNoEntry: false })) throw busy();
  if (!empty(modules)) return;
  checkJournal();
  ensurePrivateDirectory(directory);
  try { closeSync(openPrivateFileSync(lock)); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === "EEXIST") throw busy();
    throw error;
  }
  try {
    checkJournal();
    if (!empty(modules)) return;
    if (dependencyRoots(root).some(file => path.basename(file) === "node_modules" && !empty(file))) {
      throw new IncompatibleProjectError("Found existing workspace dependencies. Check this partial installation and run npm ci manually.");
    }
    await installProjectDependencies(root);
  } finally {
    unlinkSync(lock);
  }
}
