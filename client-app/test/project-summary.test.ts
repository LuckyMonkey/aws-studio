import assert from "./support/assert";
import { test } from "node:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { PROJECT_SUMMARY_LIMIT, projectSummaryFrom, readProjectSummary } from "../server/project-summary";

test("README summary is the opening prose paragraph as plain text", () => {
  const readme = [
    "<!-- generated -->",
    "# Task Board",
    "",
    "[![build](https://example.test/badge.svg)](https://example.test)",
    "",
    "Task Board is a team task tracker. It turns a project's work",
    "into a **shared board**; the [product overview](docs/overview.md)",
    "and `docs/vision.md` describe it in full.",
    "",
    "## Where things are",
    "",
    "Later prose is not the summary.",
  ].join("\n");
  assert.equal(
    projectSummaryFrom(readme),
    "Task Board is a team task tracker. It turns a project's work into a shared board; the product overview and docs/vision.md describe it in full.",
  );
});

test("README summary skips code, lists, tables and setext headings, and is bounded", () => {
  assert.equal(projectSummaryFrom("```sh\nnpm start\n```\n\n- a list\n\n| a | b |\n\nTitle\n=====\n\nThe app."), "The app.");
  assert.equal(projectSummaryFrom("# Only a heading\n\n- and a list\n"), undefined);
  const long = projectSummaryFrom(`# Long\n\n${"Sentence number one goes here. ".repeat(40)}`)!;
  assert.ok(long.length <= PROJECT_SUMMARY_LIMIT);
  assert.ok(long.endsWith("."));
  const unbroken = projectSummaryFrom(`${"word ".repeat(200)}`)!;
  assert.ok(unbroken.length <= PROJECT_SUMMARY_LIMIT && unbroken.endsWith("…"));
});

test("README summary is read from the project root and is absent without a README", (t) => {
  const root = mkdtempSync(path.join(tmpdir(), "studio-project-summary-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  assert.equal(readProjectSummary(root), undefined);
  writeFileSync(path.join(root, "readme.md"), "# Acme\n\nAcme tracks orders.\n");
  assert.deepEqual(readProjectSummary(root), { text: "Acme tracks orders.", file: "readme.md" });
});
