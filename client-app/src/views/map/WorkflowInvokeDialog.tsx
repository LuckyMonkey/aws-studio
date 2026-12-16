import { useEffect, useId, useRef, useState, type FormEvent } from "react";
import type { LocalWorkflowRunRequest, LocalWorkflowRunResult } from "../../../shared/workflow-run";
import { call } from "../../http";
import { dialogBodyClasses, dialogClasses, dialogFooterClasses, dialogHeaderClasses, dialogTitleClasses } from "../../inspector-ui";
import { Button } from "../../ui/Button";
import { Textarea } from "../../ui/FormControls";
import { Notice } from "../../ui/Surface";

export interface WorkflowInvocation {
  readonly target: string;
  readonly name: string;
  readonly revision: string;
}

export function WorkflowInvokeDialog({ invocation, unavailable, onClose }: {
  readonly invocation: WorkflowInvocation;
  readonly unavailable?: string;
  readonly onClose: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const input = useRef<HTMLTextAreaElement>(null);
  const closeButton = useRef<HTMLButtonElement>(null);
  const id = useId();
  const [json, setJson] = useState("{}");
  const [invalidJson, setInvalidJson] = useState(false);
  const [error, setError] = useState<string>();
  const [result, setResult] = useState<LocalWorkflowRunResult>();
  const [pending, setPending] = useState(false);
  const starting = useRef(false);

  useEffect(() => {
    const element = dialog.current;
    element?.showModal();
    input.current?.focus();
    return () => { if (element?.open) element.close(); };
  }, []);
  useEffect(() => { if (result) closeButton.current?.focus(); }, [result]);

  function close() {
    if (starting.current) return;
    dialog.current?.close();
    onClose();
  }

  async function invoke(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (starting.current || unavailable || result) return;
    let value: unknown;
    try { value = JSON.parse(json); }
    catch {
      setInvalidJson(true);
      setError("Enter valid JSON.");
      input.current?.focus();
      return;
    }
    starting.current = true;
    setPending(true);
    setError(undefined);
    try {
      const request: LocalWorkflowRunRequest = { mode: "dev", revision: invocation.revision, target: invocation.target, input: value };
      setResult(await call<LocalWorkflowRunResult>("/workflows/run", request));
    } catch (problem) {
      setError(problem instanceof Error ? problem.message : "Could not start the local workflow.");
    } finally {
      starting.current = false;
      setPending(false);
    }
  }

  return <dialog ref={dialog} className={dialogClasses({ size: "unsaved" })} aria-labelledby={`${id}-title`}
    onCancel={event => { event.preventDefault(); close(); }}>
    <form onSubmit={invoke} className="flex min-h-0 flex-col">
      <header className={dialogHeaderClasses}>
        <h2 id={`${id}-title`} className={dialogTitleClasses}>Invoke workflow</h2>
        <p className="mt-1 mb-0 text-caption text-graphite wrap-anywhere">{invocation.name}</p>
      </header>
      <div className={dialogBodyClasses}>
        {result ? <Notice role="status" tone="success">
          <strong>Execution started</strong>
          <p className="mt-1 mb-0">Execution ID <code className="select-all">{result.executionId}</code></p>
          <p className="mt-1 mb-0">Follow the run in the workflow’s Development Logs.</p>
        </Notice> : <>
          <label className="grid gap-1 text-label font-medium">
            JSON input
            <Textarea ref={input} value={json} rows={5} disabled={pending} spellCheck={false} autoCapitalize="off"
              aria-invalid={invalidJson} aria-describedby={invalidJson ? `${id}-error` : undefined} className="w-full font-mono"
              onChange={event => { setJson(event.currentTarget.value); setInvalidJson(false); setError(undefined); }} />
          </label>
          {pending ? <p role="status" className="m-0 text-label text-graphite">Starting workflow…</p> : null}
          {unavailable && !pending ? <Notice role="status" tone="neutral">{unavailable}</Notice> : null}
          {error ? <Notice id={`${id}-error`} role="alert">{error}</Notice> : null}
        </>}
      </div>
      <footer className={dialogFooterClasses}>
        <Button ref={closeButton} type="button" disabled={pending} onClick={close}>{result ? "Close" : "Cancel"}</Button>
        {result ? null : <Button type="submit" variant="primary" aria-busy={pending} disabled={pending || !!unavailable}>Invoke</Button>}
      </footer>
    </form>
  </dialog>;
}
