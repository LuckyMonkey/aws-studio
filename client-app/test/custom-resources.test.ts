import assert from "./support/assert";
import test from "node:test";
import { runLocalCustomResources } from "../server/custom-resources";
import { graphFixture } from "../scripts/support/graph-fixture";
import type { Snapshot } from "../shared/model";
import { snapshot } from "./browser/support/scenarios";
import { localRuntimeView } from "./browser/support/local-runtime";

test("Studio sends only its current Development inventory to the owned runner", async () => {
  const original = snapshot().snapshot;
  const model = graphFixture(9);
  const targets = model.targets.map((target, index) => ({
    ...target, role: index < 3 ? "customResource" as const : target.role,
    lanes: { ...target.lanes, local: index !== 1 },
  }));
  let graph: Snapshot = { ...original, models: { ...original.models, dev: { ...model, targets } } };
  let runtime = localRuntimeView();
  const requests: { url: string; input: { operation: string; expectedTargets: string[]; targets?: string[] } }[] = [];
  const run = (body: unknown) => runLocalCustomResources(body, {
    snapshot: () => graph,
    localStatus: async () => runtime,
    runnerOrigin: async () => "http://127.0.0.1:5209",
    fetch: async (url, options) => {
      const input = JSON.parse(String(options?.body));
      requests.push({ url: String(url), input });
      return Response.json({ operation: "delete", operationId: "local-delete",
        results: (input.targets ?? input.expectedTargets).map((target: string) => ({ target, status: "succeeded" })) });
    },
  });
  const body = { mode: "dev", operation: "delete", revision: graph.revision };
  await assert.rejects(run({ ...body, mode: "prod" }), /Development declaration mode/);
  await assert.rejects(run({ ...body, revision: "stale" }), /Refresh the Development map/);
  await assert.rejects(run(body), /Run the local stack/);
  runtime = localRuntimeView("ready");
  assert.equal((await run(body)).results[0]?.status, "succeeded");
  const expectedTargets = ["lambda:fixture-0", "lambda:fixture-2"];
  await assert.rejects(run({ ...body, targets: ["lambda:fixture-1"] }), /locally enabled Custom Resource/);
  await assert.rejects(run({ ...body, targets: ["lambda:fixture-2", "lambda:fixture-2"] }), /locally enabled Custom Resource/);
  const single = ["lambda:fixture-2"];
  const reversed = [...expectedTargets].reverse();
  assert.deepEqual((await run({ ...body, targets: single })).results.map(entry => entry.target), single);
  assert.deepEqual((await run({ ...body, targets: reversed })).results.map(entry => entry.target), reversed);
  assert.deepEqual(requests, [
    { url: "http://127.0.0.1:5209/custom-resources/run", input: { operation: "delete", expectedTargets } },
    { url: "http://127.0.0.1:5209/custom-resources/run", input: { operation: "delete", expectedTargets, targets: single } },
    { url: "http://127.0.0.1:5209/custom-resources/run", input: { operation: "delete", expectedTargets, targets: reversed } },
  ]);
  graph = { ...graph, models: { ...graph.models, dev: model } };
  await assert.rejects(run(body), /No locally enabled Custom Resources/);
  assert.equal(requests.length, 3);
});
