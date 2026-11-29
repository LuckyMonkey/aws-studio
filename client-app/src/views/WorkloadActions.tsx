import { useId, useState } from "react";
import { buttonClasses } from "../ui/Button";
import { cx } from "../ui/classes";
import type { ModelTarget } from "../../shared/model";
import { workloadRemovalLinks } from "../../shared/workload-operations";
import { useStudio } from "../studio";
import { editorLink } from "../lookup";
import { InspectorDisclosure, InspectorSwitch } from "./InspectorUI";
import { SourceLines } from "./Written";
import {
  inspectorActionGroupClasses,
  inspectorIntroClasses,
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
  const { draft, draftState, model, live, snapshot, select } = useStudio();
  const source = snapshot.source.entities[target.ref]?.value;
  const models = Object.values(snapshot.models);
  const links = workloadRemovalLinks(target.ref, models, snapshot.source.cdkLinks.edges);
  const affected = [
    ...[...links.gateways].map(id => ({ id, name: models.flatMap(item => item.gateways ?? []).find(gateway => gateway.id === id)?.title ?? id })),
    ...[...links.routes.values()].map(route => ({ id: route.id, name: route.path })),
    ...[...links.nativeTriggers.values()].map(edge => ({ id: edge.id, name: edge.label })),
  ];
  const [deleteImplementation, setDeleteImplementation] = useState(false);
  const switchId = useId();
  const disabled = !!draftState.busy || draft.conflict || model.stale || live.evaluating || draft.dirty;
  return (
    <InspectorDisclosure title="Remove workload">
      <p className={inspectorIntroClasses}>
        Remove this workload from the project configuration.
      </p>
      {affected.length ? <div className={inspectorActionGroupClasses}>
        <p className={inspectorNoteClasses}>Removal also disconnects these references.</p>
        <ul className="m-0 grid list-none gap-1 p-0">
          {affected.map(({ id, name }) => <li key={id}><button type="button" className={buttonClasses({ variant: "link" })} onClick={() => select(id)}>{name}</button></li>)}
        </ul>
      </div> : null}
      {links.blockers.size ? <ul className="m-0 grid list-none gap-1 p-0">
        {[...links.blockers].map(([id, reason]) => <li key={id} className={inspectorNoteClasses}>{reason}</li>)}
      </ul> : null}
      {target.directory ? (
        <div className={inspectorSwitchFieldClasses}>
          <label className={inspectorLabelClasses} htmlFor={switchId}>Delete folder without an archive</label>
          <InspectorSwitch id={switchId} label="Delete folder without an archive" checked={deleteImplementation}
            onChange={setDeleteImplementation} disabled={disabled} describedBy={`${switchId}-folder`} />
          <p className={cx(inspectorNoteClasses, "col-span-full")} id={`${switchId}-folder`}>
            {deleteImplementation ? <>Apply deletes <code>{target.directory}</code> and its files.</>
              : <>Apply removes <code>{target.directory}</code> and saves its files in <code>archived-workloads/</code>.</>}
          </p>
        </div>
      ) : null}
      <div className={inspectorActionGroupClasses}>
        <button
          type="button"
          className={buttonClasses({ variant: "quiet" })}
          disabled={disabled || links.blockers.size > 0}
          onClick={() => {
            draft.stageOperation({ kind: "removeWorkload", target: target.ref, deleteImplementation: !!target.directory && deleteImplementation });
            void draft.review();
          }}
        >
          Review removal
        </button>
        <p className={inspectorNoteClasses}>
          AWS removal requires a separate deployment review.
          {source ? (
            <>
              {" "}
              <a href={editorLink(snapshot.repositoryRoot, source)}>Open declaration</a>.
            </>
          ) : null}
        </p>
      </div>
    </InspectorDisclosure>
  );
}
