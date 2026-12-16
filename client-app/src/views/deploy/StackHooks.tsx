import { STACK_HOOK_LABEL, type StackHookRunView, type StackHookView } from "../../../shared/stack-hooks";
import { sectionTitleClasses } from "./DeployUI";

export function StackHooks({ hooks, deleting }: { readonly hooks?: readonly StackHookView[]; readonly deleting?: boolean }) {
  if (!hooks?.length) return null;
  return (
    <section aria-label="Production stack hooks">
      <h3 className={sectionTitleClasses}>Production stack hooks</h3>
      <p className="text-caption text-graphite">
        {deleting ? "These functions run before stack deletion starts." : "The matching functions run after the deployment is verified."}
      </p>
      <ul className="m-0 grid gap-1 pl-5 wrap-anywhere">
        {hooks.map(hook => <li key={hook.id}><code>{hook.id}</code> · {hook.events.map(phase => STACK_HOOK_LABEL[phase]).join(", ")}</li>)}
      </ul>
    </section>
  );
}

export function StackHookResults({ run }: { readonly run: StackHookRunView }) {
  return (
    <section aria-label="Stack hook results">
      <h3 className={sectionTitleClasses}>{STACK_HOOK_LABEL[run.phase]} results</h3>
      <ul className="m-0 grid gap-1 pl-5 wrap-anywhere">
        {run.results.map(result => (
          <li key={result.id} className={result.status === "failed" ? "text-refuse" : undefined}>
            <code>{result.id}</code> · {result.problem ?? (result.status === "succeeded" ? "Succeeded" : "Failed")}
          </li>
        ))}
      </ul>
    </section>
  );
}
