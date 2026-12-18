import { execFileSync } from "node:child_process";
import { userInfo } from "node:os";

const line = (value: string) => value.replace(/[\u0000-\u001f\u007f]+/g, " ").trim().slice(0, 120);

function gitConfig(root: string, key: string): string {
  try { return line(execFileSync("git", ["config", "--get", key], { cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], timeout: 5_000 })); }
  catch { return ""; }
}

/**
 * The person accepting a review in Studio, as this machine knows them: the
 * repository's Git identity, which their commits already carry, or the local
 * account name. Attributable, not authenticated: anyone able to run Studio as
 * this user can act as them, which D1 accepts for solo development.
 */
export function localApprover(root: string): string {
  const name = gitConfig(root, "user.name"), email = gitConfig(root, "user.email");
  if (name && email) return `${name} <${email}>`;
  if (name || email) return name || email;
  let account = "";
  try { account = line(userInfo().username); } catch { /* No account name: fall through. */ }
  return account ? `${account} (local account)` : "unidentified local user";
}
