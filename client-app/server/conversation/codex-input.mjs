/** Keep the Studio tether's stdin lifeline open, but send Codex its prompt
 * privately on stdin followed by EOF. Never put user text on a command line.
 * Both processes remain in the tether's process group / Windows job. */
import { spawn } from "node:child_process";
import { createInterface } from "node:readline";

const [file, ...args] = process.argv.slice(2);
const lines = createInterface({ input: process.stdin });
lines.once("line", (line) => {
  lines.close();
  const child = spawn(file, args, { shell: false, windowsHide: true, stdio: ["pipe", "inherit", "inherit"] });
  child.once("error", () => process.exit(1));
  child.stdin.on("error", () => process.exit(1));
  child.stdin.end(JSON.parse(line));
  child.once("close", (code) => process.exit(code ?? 1));
});
