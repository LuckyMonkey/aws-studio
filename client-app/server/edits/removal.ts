import { existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, realpathSync, rmdirSync } from "node:fs";
import path from "node:path";
import ts from "typescript";
import { locateConfigSource } from "aws-studio/source-index";
import type { StudioState } from "../snapshot";
import { SourceFiles, entryValue, findEntry } from "../source";
import { parseOrigin } from "../model/origin";
import { assertWritable, toRelative } from "../files";
import { assertCreationFile } from "./creation";
import { EditError } from "aws-studio/source/io";
import { removeProperty } from "./splice";
import { resolveFrameworkDirectory } from "aws-studio/config/source";
import type { ComputeDirectory } from "aws-studio/config";
import { workloadRemovalLinks } from "../../shared/workload-operations";
import { detachGatewayTool } from "./gateways";

export interface WorkloadRemovalPlan {
  readonly directory?: string;
  readonly directories: readonly string[];
  readonly changes: readonly { file: string; before: string; after: null }[];
  readonly connectionSummaries: readonly string[];
  readonly nativeTriggers: readonly string[];
}

export class WorkloadRemovalBlocked extends EditError {
  constructor(readonly issues: readonly string[]) { super(422, issues.join(" ")); }
}

function writableDirectory(root: string, directory: string): string {
  return path.dirname(assertCreationFile(root, `${toRelative(root, directory)}/index.ts`));
}

export function planWorkloadRemoval(root: string, state: StudioState, targetRef: string, overrides: Map<string, string>, deleteImplementation: boolean): WorkloadRemovalPlan {
  const models = Object.values(state.snapshot.models);
  const targets = models.flatMap(model => model.targets).filter(target => target.ref === targetRef);
  const target = targets[0];
  if (!target) throw new EditError(404, "Select a declared workload to review removal.");
  if (targets.some(item => item.directory !== target.directory)) throw new EditError(422, "This workload uses different source folders by mode. Review its removal in source.");
  const links = workloadRemovalLinks(targetRef, models, state.snapshot.source.cdkLinks.edges);
  if (links.blockers.size) throw new WorkloadRemovalBlocked([...new Set(links.blockers.values())]);
  for (const gateway of links.gateways) detachGatewayTool(root, state, gateway, target.id, overrides);
  const connectionSummaries = [
    ...[...links.gateways].sort().map(gateway => `Remove tool ${target.id} from AgentCore Gateway ${gateway.replace("gateway:agentcore:", "")}.`),
    ...[...links.routes.values()].sort((left, right) => left.id.localeCompare(right.id)).map(route => `Remove ${route.kind === "webSocket" ? "WebSocket" : "HTTP"} route ${route.path}.`),
    ...[...new Set(models.flatMap(model => (model.triggers ?? []).filter(binding => `lambda:${binding.event}` === targetRef).map(binding => `Remove ${binding.adapter} event trigger ${binding.id}.`)))].sort(),
  ];
  const references = { connectionSummaries, nativeTriggers: [...links.nativeTriggers.keys()].sort() };
  for (const origin of new Set(targets.flatMap(target => target.origins))) {
    const files = new SourceFiles(overrides), parsed = parseOrigin(origin), located = locateConfigSource(path.join(root, "framework.config.ts"), { repositoryRoot: root, host: files.host() });
    const entry = parsed && findEntry(located, parsed), value = entry && entryValue(files, entry);
    if (!entry || !value || !parsed || parsed.chain.length || !ts.isPropertyAssignment(value.parent) || !ts.isObjectLiteralExpression(value.parent.parent)) throw new EditError(422, "This declaration is computed or nested. Disconnect it and remove its owning declaration in source.");
    const file = assertWritable(root, toRelative(root, entry.file));
    overrides.set(file, removeProperty(files.text(file), files.get(file), value.parent.parent, value.parent));
  }
  if (!target.directory) return { directories: [], changes: [], ...references };
  const resolve = (value: string) => resolveFrameworkDirectory(value as ComputeDirectory, "workload removal", { repositoryRoot: root, allowMissing: true });
  const directory = resolve(target.directory);
  const others = models.flatMap(model => model.targets).filter(item => item.ref !== targetRef && item.directory).map(item => resolve(item.directory!));
  const physical = (folder: string) => existsSync(folder) ? realpathSync(folder) : folder;
  const contains = (parent: string, child: string): boolean => {
    const relative = path.relative(parent, child);
    return !path.isAbsolute(relative) && relative !== ".." && !relative.startsWith(`..${path.sep}`);
  };
  const physicalDirectory = physical(directory);
  if (others.some(other => {
    const peer = physical(other);
    return contains(physicalDirectory, peer) || contains(peer, physicalDirectory) || contains(directory, other) || contains(other, directory);
  })) throw new EditError(422, "This implementation folder is shared. Separate its source ownership before removal.");
  const changes: { file: string; before: string; after: null }[] = [];
  const directories: string[] = [];
  let total = 0;
  const visit = (folder: string): void => {
    writableDirectory(root, folder);
    if (!existsSync(folder)) return;
    directories.push(folder);
    if (directories.length > 250) throw new EditError(422, "This implementation folder needs a manual archive (too many directories).");
    for (const entry of readdirSync(folder, { withFileTypes: true })) {
      const file = path.join(folder, entry.name);
      if (entry.isSymbolicLink() || lstatSync(file).isSymbolicLink()) throw new EditError(422, "Archive contains a symbolic link. Archive this source manually before removing its declaration.");
      if (entry.isDirectory()) { if (["node_modules", ".git", ".cache"].includes(entry.name)) throw new EditError(422, "Remove local dependencies/cache from this implementation directory before reviewing its source archive."); visit(file); continue; }
      if (!entry.isFile()) throw new EditError(422, "Archive contains a non-regular file. Archive this source manually before removing its declaration.");
      const relative = toRelative(root, file);
      assertCreationFile(root, relative);
      const bytes = readFileSync(file); total += bytes.length;
      if (changes.length >= 250 || total > 5_000_000 || bytes.includes(0) || !Buffer.from(bytes.toString("utf8")).equals(bytes)) throw new EditError(422, "This implementation needs manual removal because it contains binary files or exceeds the review size limit.");
      const text = bytes.toString("utf8");
      if (!deleteImplementation) {
        const archive = `archived-workloads/${target.kind}/${target.id}/${path.relative(directory, file).replaceAll("\\", "/")}`;
        const destination = assertCreationFile(root, archive);
        if (existsSync(destination) && readFileSync(destination, "utf8") !== text) throw new EditError(422, `Archive destination ${archive} contains different user code. Choose source ownership in your editor before removal.`);
        overrides.set(destination, text);
      }
      changes.push({ file, before: text, after: null });
    }
  };
  visit(directory);
  return { directory: toRelative(root, directory), directories: directories.sort(), changes: changes.sort((left, right) => left.file.localeCompare(right.file)), ...references };
}

/** Prune only reviewed, empty directories. Unreviewed contents cause a rollback. */
export function removeEmptyWorkloadDirectories(root: string, plan: Pick<WorkloadRemovalPlan, "directories">, removed: string[]): void {
  for (const directory of [...plan.directories].sort((left, right) => right.length - left.length)) {
    const folder = writableDirectory(root, directory);
    try {
      rmdirSync(folder);
      removed.push(folder);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw new EditError(409, `Could not remove the folder ${toRelative(root, directory)}. Check for new files or open programs using it, then review again.`);
    }
  }
}

export function restoreWorkloadDirectories(root: string, removed: readonly string[]): boolean {
  let complete = true;
  for (const directory of [...removed].reverse()) {
    try { mkdirSync(writableDirectory(root, directory), { recursive: true }); }
    catch { complete = false; }
  }
  return complete;
}
