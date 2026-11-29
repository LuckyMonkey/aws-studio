import { useId, useState } from "react";
import { buttonClasses } from "../ui/Button";
import { cx } from "../ui/classes";
import type { ModelTarget } from "../../shared/model";
import { sourceEditBlocked } from "../editing-state";
import { useStudio } from "../studio";
import { InspectorSwitch } from "./InspectorUI";
import { ResourceRemoval } from "./ResourceRemoval";
import { SourceLines } from "./Written";
import {
  inspectorActionGroupClasses,
  inspectorFullWidthHelpClasses,
  inspectorLabelClasses,
  inspectorNoteClasses,
  inspectorSwitchFieldClasses,
} from "../inspector-ui";

export function WorkloadSources({ target }: { readonly target: ModelTarget }) {
  const { snapshot } = useStudio();
  const file = target.implementation?.sourceFile ?? target.directory;
  return (
    <SourceLines
      placement="header"
      lines={[
        { label: "Declared in", location: snapshot.source.entities[target.ref]?.key },
        {
          label: "Implementation",
          location: file ? { file, line: 1, column: 1, start: 0, end: 0 } : undefined,
        },
      ]}
    />
  );
}

export function ImplementationRepair({ target }: { readonly target: ModelTarget }) {
  const { draft, draftState, model, live } = useStudio();
  if (!target.directory || target.implementation?.ready !== false) return null;
  const pending = draftState.entries.some(
    (entry) =>
      entry.kind === "operation" &&
      entry.operation.kind === "implementation" &&
      entry.operation.target === target.ref,
  );
  return (
    <div className={cx(inspectorActionGroupClasses, "mt-2")}>
      <button
        className={buttonClasses({ variant: "quiet" })}
        disabled={
          pending || !!draftState.busy || draft.conflict || model.stale || live.evaluating
        }
        onClick={() => draft.stageOperation({ kind: "implementation", target: target.ref })}
      >
        {pending ? "Starter files staged" : "Create missing starter files"}
      </button>
      {pending ? (
        <p className={inspectorNoteClasses}>
          Review shows new files at this configured path. Existing files are preserved; nothing
          starts or deploys.
        </p>
      ) : null}
    </div>
  );
}

export function WorkloadRemoval({ target }: { readonly target: ModelTarget }) {
  const { draft, draftState, model, live } = useStudio();
  const [deleteImplementation, setDeleteImplementation] = useState(false);
  const switchId = useId();
  const disabled = sourceEditBlocked({ draftState, draft, model, live }) || draft.dirty;
  const pending = draftState.entries.some(
    (entry) =>
      entry.kind === "operation" &&
      entry.operation.kind === "removeWorkload" &&
      entry.operation.target === target.ref,
  );
  return (
    <ResourceRemoval
      disabled={disabled}
      status={pending ? "modified" : undefined}
      onReview={() => {
        draft.stageOperation({
          kind: "removeWorkload",
          target: target.ref,
          deleteImplementation: !!target.directory && deleteImplementation,
        });
        void draft.review();
      }}
    >
      {target.directory ? (
        <div data-slot="fields">
          <div className={inspectorSwitchFieldClasses} data-slot="field">
            <label className={inspectorLabelClasses} htmlFor={switchId} data-slot="field-label">
              Delete folder without an archive
            </label>
            <InspectorSwitch
              id={switchId}
              label="Delete folder without an archive"
              checked={deleteImplementation}
              onChange={setDeleteImplementation}
              disabled={disabled}
              describedBy={`${switchId}-folder`}
            />
            <p className={cx(inspectorFullWidthHelpClasses, "m-0")} id={`${switchId}-folder`}>
              {deleteImplementation ? (
                <>Apply deletes <code>{target.directory}</code> and its files.</>
              ) : (
                <>Apply removes <code>{target.directory}</code> and saves its files in <code>archived-workloads/</code>.</>
              )}
            </p>
          </div>
        </div>
      ) : null}
    </ResourceRemoval>
  );
}
