import { closeSync, constants, fstatSync, lstatSync, openSync, readSync, realpathSync } from "node:fs";
import path from "node:path";

/** Read one ordinary file under a canonical project or installation root.
 * Verify the opened file still matches the inspected path and never read past
 * the cap if the project replaces, links or grows the file concurrently. */
export function readConversationText(absolute: string, limit: number) {
  const info = lstatSync(absolute);
  if (
    !info.isFile() ||
    info.nlink !== 1 ||
    info.size > limit ||
    path.relative(absolute, realpathSync(absolute)) !== ""
  )
    return;
  const fd = openSync(absolute, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const opened = fstatSync(fd);
    if (
      !opened.isFile() ||
      opened.nlink !== 1 ||
      opened.dev !== info.dev ||
      opened.ino !== info.ino ||
      opened.size !== info.size ||
      opened.ctimeMs !== info.ctimeMs
    )
      return;
    const bytes = Buffer.alloc(info.size + 1);
    if (readSync(fd, bytes, 0, bytes.length, 0) !== info.size) return;
    const after = fstatSync(fd);
    if (after.nlink !== 1 || after.size !== info.size || after.ctimeMs !== opened.ctimeMs) return;
    return bytes.subarray(0, info.size).toString("utf8");
  } finally {
    closeSync(fd);
  }
}
