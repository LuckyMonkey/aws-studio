import { Select } from "../ui/FormControls";
import {
  inspectorActionLinkClasses,
  inspectorLabelFieldClasses,
  inspectorNoteClasses,
  inspectorRowActionsClasses,
} from "../inspector-ui";
import { InspectorDisclosure } from "./InspectorUI";

import { useState } from "react";
import { editorLink } from "../lookup";
import { useStudio } from "../studio";
import { FieldRow } from "./FieldRow";

/** Who follows a shared default, in words rather than shorthand. */
function usageSummary(inherited: number, overridden: number) {
  const entries = (count: number) => `${count} ${count === 1 ? "workload" : "workloads"}`;
  return overridden
    ? `Inherited by ${entries(inherited)} · overridden by ${overridden}`
    : `Inherited by ${entries(inherited)}`;
}

/** Global defaults appear beside the resource family they configure. An embedded copy takes a
 * heading only when its title adds something its container does not already say. */
export function SharedDefaults({
  families,
  title,
  description = "Applies across all islands and to future entries. Individual overrides take precedence. Select an entry to configure its deployment.",
  note,
  embedded = false,
}: {
  readonly families: readonly string[];
  readonly title?: string;
  readonly description?: string;
  readonly note?: string;
  readonly embedded?: boolean;
}) {
  const { model, snapshot, draftState } = useStudio();
  const groups = families.flatMap((name) =>
    (model.defaults ?? []).filter((group) => group.group === name),
  );
  const [chosen, setChosen] = useState(groups[0]?.ref);
  const group = groups.find((group) => group.ref === chosen) ?? groups[0];
  if (!group) return null;
  const source = snapshot.source.entities[group.ref]?.value;
  const refs = new Set(groups.map((item) => item.ref));
  const changes = draftState.entries.filter(
    (entry) => entry.kind === "field" && refs.has(entry.intent.target),
  );
  // The description, scope chooser, note, fields and source link sit 12 px apart, as every
  // inspector heading or introduction keeps from what follows it.
  const body = (
    <div className="grid min-w-0 gap-3">
      {embedded && title ? <h3 className="m-0 text-label font-semibold text-balance">{title}</h3> : null}
      <p className={inspectorNoteClasses}>{description}</p>
      {groups.length > 1 ? (
        <label className={inspectorLabelFieldClasses} data-slot="island-default-group">
          Service type
          <Select
            controlSize="panel"
            className="w-full"
            aria-label="Default service type"
            value={group.ref}
            onChange={(event) => setChosen(event.target.value)}
          >
            {groups.map((item) => (
              <option key={item.ref} value={item.ref}>
                {item.title}
              </option>
            ))}
          </Select>
        </label>
      ) : null}
      {note ? <p className={inspectorNoteClasses}>{note}</p> : null}
      <div key={group.ref} data-slot="fields">
        {[...(model.fields[group.ref] ?? [])]
          .sort((a, b) => Number(b.field.endsWith(".deploy")) - Number(a.field.endsWith(".deploy")))
          .map((fact) => (
            <FieldRow
              key={fact.field}
              target={group}
              fact={fact}
              allowInherit={!!fact.inherited}
              editability={snapshot.source.editability[group.ref]?.[fact.field]}
              usage={
                fact.usage
                  ? usageSummary(fact.usage.inherited, fact.usage.overridden)
                  : undefined
              }
            />
          ))}
      </div>
      {source ? (
        <div className={inspectorRowActionsClasses}>
          <a className={inspectorActionLinkClasses} href={editorLink(snapshot.repositoryRoot, source)}>
            Open shared defaults in VS Code
          </a>
        </div>
      ) : null}
    </div>
  );
  if (embedded) return <section>{body}</section>;
  return (
    <InspectorDisclosure
      title={title ?? "Settings"}
      status={changes.some((entry) => entry.error) ? "invalid" : changes.length ? "modified" : undefined}
    >
      {body}
    </InspectorDisclosure>
  );
}
