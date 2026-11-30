import { InspectorDisclosure } from "./InspectorUI";
import { Select } from "../ui/FormControls";
import { buttonClasses } from "../ui/Button";
import { cx } from "../ui/classes";
import {
  inspectorFieldClasses,
  inspectorLabelClasses,
  inspectorControlClasses,
  inspectorNoteClasses,
} from "../inspector-ui";
import { useId } from "react";
import { databaseConsumers } from "../../shared/managed-database";
import { useStudio } from "../studio";

/** Changing a stateful database's home is a coordinated source review, never a live move. */
export function DatabasePlacement() {
  const { model, snapshot, draft, draftState, live, select } = useStudio();
  const prefix = useId();
  const database = model.managedDatabase;
  if (!database) return null;
  const current = draft.databasePlacement(database.id) ?? {
    kind: "databasePlacement" as const,
    database: database.id,
    vpc: database.networkId,
    subnet: database.subnet,
  };
  const changed = current.vpc !== database.networkId || current.subnet !== database.subnet;
  const moving = current.vpc !== database.networkId;
  const networks = model.networks ?? [];
  const network = networks.find((item) => item.id === current.vpc);
  const consumers = databaseConsumers(Object.values(snapshot.models), database.id);
  const disabled =
    !!draftState.busy ||
    live.evaluating ||
    !!model.stale ||
    draft.conflict ||
    database.consumers === undefined;
  const error = draftState.entries.find(
    (entry) => entry.kind === "databasePlacement" && entry.edit.database === database.id,
  )?.error;
  return (
    <InspectorDisclosure
      title="Placement"
      embedded
      open={changed || !!error || undefined}
      status={error ? "invalid" : changed ? "modified" : undefined}
      className="border-t border-rule"
      data-slot="database-placement-editor"
    >
      <fieldset className="m-0 min-w-0 border-0 p-0" disabled={disabled}>
        <div data-slot="fields">
          <div className={inspectorFieldClasses} data-slot="field">
            <label
              className={inspectorLabelClasses}
              htmlFor={`${prefix}-vpc`}
              data-slot="field-label"
            >
              VPC
            </label>
            <span className={inspectorControlClasses} data-slot="control">
              <Select
                className="w-full"
                id={`${prefix}-vpc`}
                aria-label="Database VPC"
                value={current.vpc}
                onChange={(event) =>
                  draft.setDatabasePlacement({ ...current, vpc: event.target.value })
                }
              >
                {networks.map((item) => (
                  <option key={item.id} value={item.id}>
                    {item.name ?? item.id} · {item.cidr}
                  </option>
                ))}
              </Select>
            </span>
          </div>
          <div className={inspectorFieldClasses} data-slot="field">
            <label
              className={inspectorLabelClasses}
              htmlFor={`${prefix}-subnet`}
              data-slot="field-label"
            >
              Subnets
            </label>
            <span className={inspectorControlClasses} data-slot="control">
              <Select
                className="w-full"
                id={`${prefix}-subnet`}
                aria-label="Database subnets"
                value={current.subnet}
                onChange={(event) =>
                  draft.setDatabasePlacement({
                    ...current,
                    subnet: event.target.value as "private" | "isolated",
                  })
                }
              >
                <option value="isolated">Isolated</option>
                <option value="private">Private</option>
              </Select>
            </span>
          </div>
        </div>
      </fieldset>
      <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1">
        <button
          type="button"
          className={buttonClasses({ variant: "link", size: "compact" })}
          onClick={() => select(`island:vpc:${current.vpc}`)}
          data-slot="database-home"
        >
          View VPC
        </button>
        <button
          type="button"
          className={buttonClasses({ variant: "link", size: "compact" })}
          disabled={disabled}
          onClick={() => draft.requestNavigation(() => draft.beginCreation("vpc"))}
        >
          Create a VPC
        </button>
      </div>
      {moving ? (
        <div
          className="my-3 rounded-md border border-rule-strong bg-wash p-3"
          role="status"
          data-slot="database-placement-impact"
        >
          <strong className="text-label font-medium">Coordinated placement review</strong>
          <p className="my-2 text-caption">
            The database and {consumers.length} connected framework{" "}
            {consumers.length === 1 ? "workload" : "workloads"} will use{" "}
            {network?.name ?? current.vpc}. Their database access, IAM login and connection
            settings are preserved.
          </p>
          <ul className="pl-4.5 text-caption wrap-anywhere">
            {consumers.map((consumer) => (
              <li key={consumer.target}>
                <code>{consumer.target}</code>
              </li>
            ))}
          </ul>
        </div>
      ) : null}
      <p className={cx(inspectorNoteClasses, "mt-3")} data-slot="database-migration-note">
        Moving an existing RDS database to another VPC requires a migration and cutover.
      </p>
      {changed ? (
        <button
          className={cx(buttonClasses({ variant: "link" }), "text-caption")}
          disabled={disabled}
          onClick={() =>
            draft.setDatabasePlacement({
              kind: "databasePlacement",
              database: database.id,
              vpc: database.networkId,
              subnet: database.subnet,
            })
          }
        >
          Restore current placement
        </button>
      ) : null}
      {database.consumers === undefined ? (
        <p className="mt-0 mb-2 text-refuse wrap-anywhere text-caption">
          Restart Studio to load the database consumer index before changing placement.
        </p>
      ) : null}
      {error ? (
        <p className="mt-0 mb-2 text-refuse wrap-anywhere text-caption" role="alert">
          {error}
        </p>
      ) : null}
    </InspectorDisclosure>
  );
}
