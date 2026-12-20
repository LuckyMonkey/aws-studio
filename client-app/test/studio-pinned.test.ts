import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { pinnedStudio, studioBuildKey } from "../../scripts/studio-pinned.mjs";
import { dependencyRoots } from "aws-studio/source/workspace";
import assert from "./support/assert";

test("pinned Studio reuses a completed build only for matching inputs and ignores interrupted builds", t => {
  const root = realpathSync(mkdtempSync(path.join(tmpdir(), "studio pinned ")));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  execFileSync("git", ["init", "--quiet"], { cwd: root });
  const put = (name: string, text: string) => {
    const file = path.join(root, name);
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, text);
    return file;
  };
  put("client-app/server/control.ts", "one");
  put("scripts/studio-release.json", "{}");
  const key = studioBuildKey(root);
  put(".cache/studio-pinned/building-abandoned/aws-studio/scripts/studio.mjs", "partial");
  put(".cache/studio-pinned/" + key + "/aws-studio/package.json", "{}");
  assert.throws(() => pinnedStudio(root), /Incomplete pinned Studio/);
  const entry = put(".cache/studio-pinned/" + key + "/aws-studio/scripts/studio.mjs", "complete");
  put(".cache/studio-pinned/" + key + "/aws-studio/node_modules/fixture/index.js", "installed");
  assert.deepEqual(dependencyRoots(root), [], "an installed Studio must never invalidate the development host's dependency observations");
  assert.equal(pinnedStudio(root), entry);
  put("client-app/server/control.ts", "two");
  assert.notEqual(studioBuildKey(root), key);
  put("client-app/server/control.ts", "one");
  assert.equal(pinnedStudio(root), entry);
  put("scripts/studio-release.json", '{"frameworkVersion":"next"}');
  assert.notEqual(studioBuildKey(root), key);
});
