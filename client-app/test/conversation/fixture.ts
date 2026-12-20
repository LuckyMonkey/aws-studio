import { createSnapshotFixture } from "../support/source-fixture";
import { SnapshotBuilder } from "../../server/snapshot";
import { buildConversationContext } from "../../src/sightline/agent-context";
import { buildSightline } from "../../src/sightline/build";
import type { Snapshot, Mode } from "../../shared/model";

export async function taskBoard() {
  const fixture = createSnapshotFixture();
  const builder = new SnapshotBuilder(fixture.root, () => {});
  try {
    const { snapshot } = await builder.refresh();
    if (snapshot.models.dev.status !== "ok") throw new Error("The Task Board model is unavailable.");
    return { snapshot, dispose: fixture.dispose };
  } catch (error) {
    fixture.dispose();
    throw error;
  } finally {
    await builder.dispose();
  }
}

export function capture(snapshot: Snapshot, mode: Mode = "dev") {
  const target = { availability: "missing-profile", observed: { availability: "not-loaded" } } as const;
  return buildConversationContext(
    buildSightline({
      capturedAt: "2026-12-16T00:00:00.000Z",
      mode,
      snapshot,
      pathname: "/",
      source: {
        latestRevision: snapshot.revision,
        evaluating: false,
        connected: true,
        dirty: false,
        conflicted: false,
      },
      deployments: { dev: target, prod: target },
      workspace: {},
      aliases: {},
      activity: { availability: "not-loaded" },
    }),
    undefined,
    snapshot.models[mode],
    {
      name: snapshot.application?.name,
      summary: snapshot.projectSummary?.text,
      descriptions: snapshot.descriptions.values,
    },
  );
}
