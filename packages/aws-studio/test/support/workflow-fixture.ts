import { once } from "node:events";
import type { AddressInfo } from "node:net";
import express from "express";
import { defineFrameworkConfig, succeed, workflow } from "../../src/config";
import { LocalWorkflowEngine } from "../../local/invocation/src/workflows";
import { registerWorkflowRun } from "../../local/invocation/src/workflow-run";

/** Exercise the real invocation endpoint without exposing runner internals to Studio. */
export async function startWorkflowFixture(root: string) {
  const config = defineFrameworkConfig({
    defaults: { lambda: { runtime: "nodejs24", packaging: "zip", architecture: "arm64", memorySize: 128, timeoutSeconds: 10, bundling: {} } },
    http: [], webSocket: [], services: [], events: [],
    workflows: [{ fixture: workflow(({ input }) => succeed(input), { deploy: "local-only", timeoutSeconds: 10 }) }],
  });
  const engine = new LocalWorkflowEngine({
    config, repositoryRoot: root, runnerUrl: "http://127.0.0.1",
    tasks: { submit: () => { throw new Error("No tasks are declared in this fixture."); }, wait: async runId => ({ runId }), stop: async runId => ({ runId }) },
  });
  const app = express();
  app.use(express.json());
  registerWorkflowRun(app, { start: (id, input) => engine.start(id, input), rejected: () => {} });
  const runner = app.listen(0, "127.0.0.1");
  await once(runner, "listening");
  const close = async () => {
    runner.closeAllConnections();
    await new Promise<void>(resolve => runner.close(() => resolve()));
    await engine.shutdown();
  };
  const port = (runner.address() as AddressInfo).port;
  return { engine: { list: () => engine.list(), get: (id: string) => engine.get(id) }, port, close };
}
