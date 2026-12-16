import { execFileSync } from "node:child_process";
import { lstatSync, mkdtempSync, readdirSync, readFileSync, readlinkSync, realpathSync, renameSync, rmSync, rmdirSync, symlinkSync, unlinkSync, writeFileSync } from "node:fs";
import path from "node:path";
import { currentReviewRecord, serializeReviewRecord } from "aws-studio/contract-chain/core";
import selection from "../../scripts/starters.json";
import { APP_CONTEXT_KEY, APP_ID_CONTEXT_KEY, TARGETS_CONTEXT_KEY, newAppId, projectTargets } from "aws-studio/deploy/targets";
import { publicStarterPath, readStarterFiles, readStarterSelection, writeStarterFiles } from "../../scripts/test-project-source.mjs";
import { IncompatibleProjectError } from "./project-errors";
import { studioInstallation, studioRelease } from "./project-release";
import { installProjectDependencies } from "./project-install";

function filesFromInstalledStarter(root: string, directory = root): ReturnType<typeof readStarterFiles> {
  return readdirSync(directory, { withFileTypes: true }).flatMap(entry => {
    const file = path.join(directory, entry.name);
    const relative = path.relative(root, file).split(path.sep).join("/");
    if (!publicStarterPath(relative) || (!entry.isDirectory() && !entry.isFile())) {
      throw new IncompatibleProjectError(`The installed starter contains an unsupported path at ${relative}.`);
    }
    return entry.isDirectory() ? filesFromInstalledStarter(root, file)
      : [{ relative, mode: lstatSync(file).mode & 0o777, bytes: readFileSync(file) }];
  });
}

function availableTarget(directory: string): "absent" | "empty" {
  try {
    if (lstatSync(directory).isDirectory() && readdirSync(directory).length === 0) return "empty";
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return "absent";
    throw error;
  }
  throw new IncompatibleProjectError(`Choose an empty or new project directory. ${directory} already contains files or is not a regular directory.`);
}

function rebaseWorkspaceLinks(staging: string, target: string, lockEntries: Record<string, { link?: boolean; resolved?: string }>): void {
  for (const [file, entry] of Object.entries(lockEntries)) {
    if (!entry.link) continue;
    const link = path.join(staging, file);
    const workspace = realpathSync(link);
    const relative = path.relative(staging, workspace);
    if (!relative || relative === ".." || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative) ||
        relative !== path.normalize(entry.resolved ?? "") || !lstatSync(workspace).isDirectory()) {
      throw new IncompatibleProjectError(`The new project's installed workspace link at ${file} leaves its locked workspace.`);
    }
    // npm writes relative links on POSIX and can write absolute junctions on NTFS.
    if (path.isAbsolute(readlinkSync(link))) {
      if (process.platform !== "win32") throw new IncompatibleProjectError(`The new project's workspace link at ${file} cannot be moved safely.`);
      unlinkSync(link);
      symlinkSync(path.join(target, relative), link, "junction");
    }
  }
}

export function projectDestination(directory: string, packageName?: string) {
  const requested = path.resolve(directory);
  const parent = realpathSync(path.dirname(requested));
  const target = path.join(parent, path.basename(requested));
  const relative = path.relative(realpathSync(studioInstallation), target);
  if (!relative || (!path.isAbsolute(relative) && relative !== ".." && !relative.startsWith(`..${path.sep}`))) {
    throw new IncompatibleProjectError("Create the project outside the AWS Studio installation.");
  }
  availableTarget(target);
  const name = packageName ?? path.basename(target);
  const appId = newAppId();
  try { projectTargets({ app: name, appId, targets: {} }); }
  catch (error) { throw new IncompatibleProjectError(`${String(error)} Pass --name to choose a valid project and deployment name.`); }
  return { target, parent, name, appId };
}

export function defaultStarterFiles(): ReturnType<typeof readStarterFiles> {
  const starter = path.join(studioInstallation, "release/starter");
  try { return filesFromInstalledStarter(starter); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT" || (error as NodeJS.ErrnoException).path !== starter) throw error;
    return readStarterFiles(readStarterSelection(studioInstallation));
  }
}

export interface StarterSource {
  readonly commit: string;
  readonly app: string;
  files(): ReturnType<typeof readStarterFiles>;
}

/** Creation only. Never infer or backfill the origin of a checkout being opened. */
export function initializeStarter(root: string, source: Pick<StarterSource, "commit" | "app">) {
  if (!/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(source.commit) || !/^[a-z][a-z0-9-]*$/.test(source.app)) {
    throw new IncompatibleProjectError("Invalid starter origin.");
  }
  const lock = JSON.parse(readFileSync(path.join(root, "package-lock.json"), "utf8"));
  const framework = lock.packages["node_modules/aws-studio"];
  const origin = { version: 1, repository: selection.repository, commit: source.commit, directory: source.app,
    studioVersion: studioRelease, frameworkVersion: framework.version, frameworkIntegrity: framework.integrity };
  writeFileSync(path.join(root, "aws-studio.starter.json"), JSON.stringify(origin, null, 2) + "\n", { flag: "wx" });
  // The template author's acceptance cannot apply to this new identity and lock.
  const review = path.join(root, "graphql-chain.review.json");
  if (!lstatSync(review, { throwIfNoEntry: false })) return false;
  writeFileSync(review, serializeReviewRecord(currentReviewRecord(null)));
  return true;
}

export async function createStudioProject(directory: string, packageName?: string, selected?: StarterSource): Promise<string> {
  const { target, parent, name, appId } = projectDestination(directory, packageName);
  const files = selected ? selected.files() : defaultStarterFiles();
  const staging = mkdtempSync(path.join(parent, ".aws-studio-create-"));
  try {
    writeStarterFiles(staging, files);
    const manifestPath = path.join(staging, "package.json"), lockPath = path.join(staging, "package-lock.json");
    const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
    const lock = JSON.parse(readFileSync(lockPath, "utf8"));
    manifest.name = lock.name = lock.packages[""].name = name;
    writeFileSync(manifestPath, JSON.stringify(manifest, null, 2) + "\n");
    writeFileSync(lockPath, JSON.stringify(lock, null, 2) + "\n");
    const cdkPath = path.join(staging, "cdk-app/cdk.json");
    const cdk = JSON.parse(readFileSync(cdkPath, "utf8"));
    cdk.context[APP_CONTEXT_KEY] = name;
    cdk.context[APP_ID_CONTEXT_KEY] = appId;
    // A newly created repository starts with no destination inherited from its starter.
    delete cdk.context[TARGETS_CONTEXT_KEY];
    writeFileSync(cdkPath, JSON.stringify(cdk, null, 2) + "\n");
    const needsReview = initializeStarter(staging, selected ?? selection);
    await installProjectDependencies(staging);
    execFileSync("git", ["init", "--initial-branch=main"], { cwd: staging, stdio: ["ignore", 2, 2], windowsHide: true });
    rebaseWorkspaceLinks(staging, target, lock.packages);
    if (availableTarget(target) === "empty") rmdirSync(target);
    renameSync(staging, target);
    if (needsReview) process.stderr.write("This new app needs its own GraphQL review. Open GraphQL → Schema → Check again, then review API, Codegen and client in order.\n");
    return target;
  } finally {
    rmSync(staging, { recursive: true, force: true });
  }
}
