import type { Express } from "express";
import { parseTargetReference, WorkflowStateError, WORKFLOW_ERROR_NAMES, type TargetReference } from "aws-studio/config";

/** Manual execution enters from Docker exec. Workload submissions use the
 * separate endpoint that verifies a declared startsWorkflow binding. */
export function registerWorkflowRun(app: Express, runner: {
  start(id: string, input: unknown): { executionId: string };
  rejected(body: unknown, error: unknown): void;
}): void {
  app.post("/workflows/run", (request, response) => {
    const address = request.socket.remoteAddress;
    if ((address !== "127.0.0.1" && address !== "::ffff:127.0.0.1") ||
        request.get("origin") !== undefined || !/^127\.0\.0\.1:\d+$/.test(request.get("host") ?? "")) {
      response.status(403).json({ error: "Use Studio to invoke a local workflow." });
      return;
    }
    const body = request.body as { target?: unknown; input?: unknown } | undefined;
    if (!request.is("application/json") || !body || typeof body.target !== "string" ||
        Object.keys(body).length !== 2 || !Object.hasOwn(body, "input") || !body.target.startsWith("workflow:")) {
      response.status(400).json({ error: "Supply a declared workflow target and JSON input." });
      return;
    }
    try {
      const target = parseTargetReference(body.target as TargetReference);
      const execution = runner.start(target.id, body.input);
      response.status(202).json({ executionId: execution.executionId });
    } catch (error) {
      runner.rejected(body, error);
      if (error instanceof WorkflowStateError && error.errorName === WORKFLOW_ERROR_NAMES.dataLimitExceeded) {
        response.status(400).json({ error: error.message });
      } else {
        response.status(409).json({ error: "The local runner could not start the selected workflow. Check Development Logs for details." });
      }
    }
  });
}
