import type { Response } from "express";
import { EditError } from "aws-studio/source/io";
import type { InspectorDraftErrorReport } from "../shared/api";

/** Validation can throw before it returns a Promise. Both paths share one JSON contract. */
export function sendJson(response: Response, run: () => unknown | Promise<unknown>, draftErrorReport?: () => InspectorDraftErrorReport | undefined): void {
  Promise.resolve().then(run).then(
    body => { if (!response.destroyed) response.json(body); },
    (error: unknown) => {
      if (response.destroyed) return;
      const candidate = error instanceof EditError ? error.status : (error as { status?: unknown })?.status;
      const status = typeof candidate === "number" && candidate >= 400 && candidate <= 599 ? candidate : 500;
      const inspectorDraftError = draftErrorReport?.();
      response.status(status).json({ error: error instanceof Error ? error.message : String(error), ...(inspectorDraftError ? { inspectorDraftError } : {}) });
    },
  );
}
