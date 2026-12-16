import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { chmod, copyFile, lstat, mkdir, readdir, readlink, realpath, symlink, unlink } from "node:fs/promises";
import path from "node:path";
import type { ValidationOptions } from "aws-studio/contract-chain/evaluation";

function contains(parent: string, file: string): boolean {
  const relative = path.relative(parent, file);
  return relative !== ".." && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative);
}

async function checksum(file: string, signal: AbortSignal): Promise<string> {
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(file, { signal })) hash.update(chunk);
  return hash.digest("hex");
}

/** A physical framework module must resolve its workspace peer from the same
 * captured app as the test importing it. Other installed packages can retain
 * the evaluator's existing read-only links. The caller owns capture disposal.
 */
export async function withCapturedFramework<T>(project: string, options: Pick<ValidationOptions, "cwd" | "readPaths" | "readOnlyCwd" | "signal">, run: () => Promise<T>): Promise<T> {
  const root = await realpath(project), capture = await realpath(options.cwd);
  const modules = path.join(capture, "node_modules"), projected = path.join(modules, "aws-studio");
  const entry = await lstat(projected).catch(error => { if (error.code !== "ENOENT") throw error; });
  // An application can have no framework import or an already rebased workspace package.
  if (!entry) return run();
  if (!options.readOnlyCwd || contains(root, capture) || contains(capture, root) || await realpath(modules) !== modules) throw new Error("The framework requires a separate read-only project capture.");
  const source = await realpath(projected);
  if (contains(capture, source)) return run();
  const installed = path.join(root, "node_modules", "aws-studio");
  const admitted = (options.readPaths ?? []).filter(directory => path.basename(directory) === "node_modules" && contains(root, directory));
  if (!entry.isSymbolicLink() || source !== installed || !admitted.includes(path.dirname(installed)) || !(await lstat(installed)).isDirectory())
    throw new Error("The framework capture does not match its admitted project installation.");

  // Rebase nested npm links after regular files exist. In particular, a workspace
  // target referenced by an installed package must resolve to captured bytes.
  const links: { file: string; target: string; directory: boolean }[] = [];
  const modes: { directory: string; mode: number }[] = [];
  const { signal } = options;
  async function visit(original: string, copy: string, build: boolean): Promise<void> {
    signal.throwIfAborted();
    const stat = await lstat(original);
    if (stat.isSymbolicLink()) {
      const physical = await realpath(original);
      if (!contains(root, physical)) throw new Error("An installed framework link leaves the project.");
      const target = path.join(capture, path.relative(root, physical));
      const targetStat = await lstat(physical);
      if (!targetStat.isDirectory() && !targetStat.isFile()) throw new Error("A framework link names a special file.");
      const isDirectory = targetStat.isDirectory();
      if (build) { links.push({ file: copy, target, directory: isDirectory }); return; }
      const end = await realpath(target), actual = await lstat(copy);
      if (!contains(capture, end) && !admitted.some(directory => contains(directory, end))) throw new Error("A projected framework link leaves its admitted dependencies.");
      if (process.platform === "win32" && !isDirectory) {
        if (!actual.isFile() || actual.nlink !== 1 || await checksum(copy, signal) !== await checksum(end, signal)) throw new Error("A projected dependency file link changed.");
      } else if (!actual.isSymbolicLink() || await realpath(copy) !== end || path.toNamespacedPath(path.resolve(path.dirname(copy), await readlink(copy))) !== path.toNamespacedPath(target)) throw new Error("A projected dependency link changed.");
      return;
    }
    if (stat.isDirectory()) {
      if (build) await mkdir(copy, { mode: 0o700 });
      if (!(await lstat(copy)).isDirectory()) throw new Error("A projected framework directory changed.");
      const names = (await readdir(original)).sort();
      if (!build && JSON.stringify(names) !== JSON.stringify((await readdir(copy)).sort())) throw new Error("The projected framework inventory changed.");
      for (const name of names) await visit(path.join(original, name), path.join(copy, name), build);
    } else if (stat.isFile()) {
      if (build) await copyFile(original, copy);
      else if (!(await lstat(copy)).isFile() || await checksum(original, signal) !== await checksum(copy, signal)) throw new Error("A projected framework file changed.");
    } else throw new Error("The installed framework contains a special file.");
    if (build && stat.isDirectory()) modes.push({ directory: copy, mode: stat.mode & 0o777 });
    else if (build) await chmod(copy, stat.mode & 0o777);
    else if (((await lstat(copy)).mode & 0o777) !== (stat.mode & 0o777)) throw new Error("A projected framework file mode changed.");
  }
  // Only the evaluator-created link is replaced. Its finally block removes the
  // whole private capture on setup failure, cancellation, or worker completion.
  signal.throwIfAborted();
  await unlink(projected);
  await visit(source, projected, true);
  for (const { file, target, directory } of links) {
    signal.throwIfAborted();
    const end = await realpath(target);
    if (!contains(capture, end) && !admitted.some(parent => contains(parent, end))) throw new Error("A projected framework link leaves its admitted dependencies.");
    if (process.platform === "win32" && !directory) await copyFile(end, file);
    else await symlink(process.platform === "win32" ? target : path.relative(path.dirname(file), target), file, directory ? "junction" : "file");
  }
  for (const item of modes) await chmod(item.directory, item.mode);
  await visit(source, projected, false);
  const result = await run();
  await visit(source, projected, false);
  return result;
}
