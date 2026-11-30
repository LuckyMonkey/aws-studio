import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { parseEnv } from "node:util";
import { inspectDatabaseSettings } from "aws-studio/config/database";
import { DeploymentInputService } from "../server/deployment-input-edits";
import { failedModel } from "../server/model/project";
import type { Snapshot } from "../shared/model";

test("reviewing production input edits rejects an invalid winning RDS override without exposing or saving it", () => {
  const root = mkdtempSync(path.join(tmpdir(), "studio-rds-input-review-"));
  try {
    mkdirSync(path.join(root, "cdk-app"));
    const file = path.join(root, "cdk-app/.env.prod");
    const original = "DATABASE_INSTANCE_CLASS=db.t3.micro\nUNRELATED=previous\n";
    writeFileSync(file, original);
    const snapshot: Pick<Snapshot, "revision" | "models"> = {
      revision: "initial",
      models: { dev: failedModel("dev", new Error(), 0), prod: failedModel("prod", new Error(), 0) },
    };
    const service = new DeploymentInputService(root, {
      current: { snapshot, evaluation: { previewDatabaseInputs(text) {
        const { sources, issue } = inspectDatabaseSettings({ getContext: () => undefined, env: parseEnv(text) });
        return { settingSources: sources, settingsPreview: { inputFile: "cdk-app/.env.prod", issue } };
      } } },
      refresh: async () => ({ snapshot }),
    });
    const plan = (name: string, value: string) => service.plan([
      { mode: "prod", hash: service.details("prod").hash, edits: [{ name, value }] },
    ], "initial");
    const refuse = (error: unknown) => {
      assert.ok(error instanceof Error);
      assert.match(error.message, /settings\.instanceClass from DATABASE_INSTANCE_CLASS.*cdk-app\/\.env\.prod/);
      assert.doesNotMatch(error.message, /private-fixture/);
      return true;
    };
    assert.throws(() => plan("DATABASE_INSTANCE_CLASS", "private-fixture"), refuse);
    assert.equal(readFileSync(file, "utf8"), original);
    writeFileSync(file, original.replace("db.t3.micro", "private-fixture"));
    assert.throws(() => plan("DATABASE_INSTANCE_CLASS", "other-private-fixture"), refuse);
    assert.equal(plan("UNRELATED", "updated").ok, true);
    assert.equal(plan("DATABASE_INSTANCE_CLASS", "").ok, true, "blank falls through to the framework setting");
  } finally { rmSync(root, { recursive: true, force: true }); }
});
