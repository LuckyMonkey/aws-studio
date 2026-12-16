import { sourceEditBlocked } from "../editing-state";
import { FRAMEWORK_INPUT_GROUPS } from "../../shared/deployment-inputs";
import { InspectorDisclosure, InspectorSwitch } from "./InspectorUI";
import { Select, TextInput, UnitInput } from "../ui/FormControls";
import { buttonClasses } from "../ui/Button";
import { cx } from "../ui/classes";
import {
  inspectorFieldClasses,
  inspectorSwitchFieldClasses,
  inspectorLabelClasses,
  inspectorControlClasses,
  inspectorHelpClasses,
  inspectorFullWidthHelpClasses,
  inspectorWideFieldClasses,
  inspectorIntroClasses,
  inspectorRowActionsClasses,
  inspectorActionLinkClasses,
  inspectorNoteClasses,
} from "../inspector-ui";
import {
  DATABASE_SETTING_INPUTS,
  resolveDatabaseSettings,
  type DatabaseSettings,
  type DatabaseSettingsInput,
} from "aws-studio/config/database";
import { useId, type ReactNode } from "react";
import type { DatabaseEntry } from "../draft-entries";
import { useStudio } from "../studio";
import { openEnvironmentVariable } from "../environment-variable-link";
import {
  databaseSettingFields as fields,
  databaseSettingFieldName as fieldName,
  type DatabaseSettingsGroup as Group,
} from "../database-settings-presentation";

import { SharedDefaults } from "./SharedDefaults";
import { DatabaseSettingResolution, DatabaseSettingsTargetPicker, useDatabaseSettingsPreview } from "./DatabaseSettingsPreview";

const groups: readonly { id: Group; title: string; help: string }[] = [
  {
    id: "capacity",
    title: "Capacity and storage",
    help: "Writer sizing and storage autoscaling.",
  },
  {
    id: "resilience",
    title: "Availability and backups",
    help: "Standby and replicas add billed capacity. Replicas require backups and can return stale reads.",
  },
  {
    id: "connections",
    title: "Proxy and connections",
    help: "Proxy adds billed capacity for application writer connections.",
  },
  {
    id: "maintenance",
    title: "Maintenance and logs",
    help: "Review engine upgrades and immediate application before deploying.",
  },
];

/** All settings use the existing declaration resolver and guarded source transaction. */
export function ManagedDatabaseControls({ children }: { readonly children?: ReactNode }) {
  const { model, snapshot, draft, draftState, live, select } = useStudio();
  const production = useDatabaseSettingsPreview();
  const prefix = useId();
  const database = model.managedDatabase;
  if (!database) return null;
  const productionDatabase = production.database;
  const preview = productionDatabase?.id === database.id ? production.preview : undefined;
  const previewIssue = preview?.issue;
  const productionResources = snapshot.models.prod.resources;
  const staged = draftState.entries.find(
    (entry): entry is DatabaseEntry => entry.kind === "database" && entry.database === database.id,
  );
  const authored = staged?.settings ?? database.authored;
  const mappings = database.provisioning !== "framework" || database.settingsInputs === undefined
    ? undefined : staged?.settingsInputs ?? database.settingsInputs;
  const parametersId = FRAMEWORK_INPUT_GROUPS.database.id;
  const hasParameters = productionResources.some(resource => resource.id === parametersId);
  let settings: DatabaseSettings;
  try {
    settings = resolveDatabaseSettings({
      getContext: () => undefined,
      env: {},
      defaults: authored,
    });
  } catch {
    settings = { ...database.settings, ...authored };
  }
  const error = staged?.error;
  const placement = draftState.entries.find((entry) => entry.kind === "databasePlacement" && entry.edit.database === database.id);
  const settingsModified = !!staged || !!placement;
  const settingsInvalid = !!error || !!placement?.error || !!previewIssue;
  const disabled = sourceEditBlocked({ draftState, draft, model, live });
  const inputNames = new Set<string>(Object.values(DATABASE_SETTING_INPUTS));
  const overrideFile = productionResources.find(resource => resource.deploymentFile?.mode === "prod")?.deploymentFile;
  const overrides = overrideFile?.entries.filter(entry => entry.status === "configured" && !entry.notRead && inputNames.has(entry.name)) ?? [];
  const overrideNames = new Set(overrides.map(entry => entry.name));
  const sourceOf = (field: keyof DatabaseSettings) => preview && production.sources?.[field];
  const usesExternalSource = (field: keyof DatabaseSettings) => {
    const selected = sourceOf(field);
    return selected ? ["context", "override", "mapping"].includes(selected.kind)
      || mappings?.[field] !== productionDatabase?.settingsInputs?.[field] && !!mappings?.[field]
      : !!mappings?.[field] || (!preview || preview.inputFile === overrideFile?.path) && overrideNames.has(DATABASE_SETTING_INPUTS[field]);
  };
  const settingSource = (field: keyof DatabaseSettings) => {
    const mapping = mappings?.[field];
    const selected = sourceOf(field);
    const variable = selected?.variable ?? DATABASE_SETTING_INPUTS[field];
    const override = selected ? selected.kind === "override" : (!preview || preview.inputFile === overrideFile?.path) && overrideNames.has(variable);
    const context = selected?.kind === "context" ? selected.contextKey : undefined;
    const mappedFallback = selected?.input === mapping && (selected?.kind === "literal" || selected?.kind === "default");
    if (!mapping && !override && !context) return null;
    return (
      <span data-slot="database-setting-source">
        {mapping ? (
          <span className="block">
            {mappedFallback ? "Unset mapping" : override || context ? "Shadowed mapping" : "Mapped input"}{" "}
            <button type="button" className={buttonClasses({ variant: "link", className: "wrap-anywhere" })} onClick={() => select(mapping)}>
              {mapping.replace(/^resource:/, "")}
            </button>
          </span>
        ) : null}
        {override ? (
          <span className="block">
            CDK override{" "}
            {preview && preview.inputFile !== overrideFile?.path ? <code>{variable}</code> : (
              <button type="button" className={buttonClasses({ variant: "link", className: "wrap-anywhere" })} onClick={() => openEnvironmentVariable(select, "prod", variable)}>
                {variable}
              </button>
            )}
          </span>
        ) : null}
        {context ? <span className="block">CDK context override <code>{context}</code></span> : null}
      </span>
    );
  };
  const logExportSource = settingSource("logExports");
  const createMapping = (field: keyof DatabaseSettings) => {
    const value = settings[field];
    draft.requestNavigation(() => draft.beginCreation("input", {
      id: field, group: "database", linkedToEnv: true,
      envName: DATABASE_SETTING_INPUTS[field].replace(/^DATABASE_/, "APP_DB_"),
      ...(value === undefined || Array.isArray(value) && !value.length ? {} : { defaultValue: String(value) }),
      databaseId: database.id, databaseField: field,
    }));
  };
  const connectionsUseFallback = usesExternalSource("proxyEnabled") || usesExternalSource("readReplicaCount");
  const summaryUsesFallback = (["engineVersion", "instanceClass", "allocatedStorage", "maxAllocatedStorage"] as const).some(usesExternalSource);
  const update = (key: keyof DatabaseSettings, value: unknown) => {
    const next = { ...authored } as Record<string, unknown>;
    if (value === undefined || value === "") delete next[key];
    else next[key] = value;
    draft.setDatabase(database.id, next as DatabaseSettingsInput);
  };
  // Extra rows join the same ruled list, so the first of them keeps its rule and padding.
  const inputs = (group: Group, extra?: ReactNode) => (
    <div data-slot="fields">
      {fields
        .filter((field) => field.group === group)
        .map((field) => {
          const value = settings[field.key];
          const id = `${prefix}-${field.key}`;
          const unavailable =
            field.key.startsWith("proxy") && field.key !== "proxyEnabled" && !settings.proxyEnabled && !usesExternalSource("proxyEnabled")
              ? "Enable Proxy to configure its pool."
              : ["readReplicaInstanceClass", "readReplicaMultiAz"].includes(field.key) &&
                  !settings.readReplicaCount && !usesExternalSource("readReplicaCount")
                ? "Add a read replica to configure its sizing."
                : field.key === "iops" && settings.storageType === "gp2" && !usesExternalSource("storageType")
                  ? "Custom IOPS requires gp3 or io2."
                  : field.key === "throughput" && settings.storageType !== "gp3" && !usesExternalSource("storageType")
                    ? "Custom throughput requires gp3."
                    : undefined;
          const invalid = !!error?.includes(`settings.${field.key}`) || !!previewIssue?.settings.includes(field.key);
          const errorId = error?.includes(`settings.${field.key}`) ? `${prefix}-error` : `${prefix}-preview`;
          const overridden = Object.hasOwn(authored, field.key);
          const source = settingSource(field.key);
          if (unavailable && !overridden && !invalid && !source) return null;
          return (
            <div
              className={
                field.type === "boolean" ? inspectorSwitchFieldClasses : inspectorFieldClasses
              }
              key={field.key}
              data-slot="field"
            >
              <label className={inspectorLabelClasses} htmlFor={id} data-slot="field-label">
                {field.label}
              </label>
              <span className={inspectorControlClasses} data-slot="control">
                {field.type === "boolean" ? (
                  <InspectorSwitch
                    id={id}
                    label={field.label}
                    checked={value === true}
                    disabled={disabled || !!unavailable}
                    onChange={(checked) => update(field.key, checked)}
                    invalid={invalid}
                  />
                ) : field.options ? (
                  <Select
                    controlSize="panel"
                    className="w-full"
                    id={id}
                    aria-label={field.label}
                    value={String(value)}
                    disabled={disabled || !!unavailable}
                    onChange={(event) => update(field.key, event.target.value)}
                  >
                    {field.options.map((option) => (
                      <option key={option}>{option}</option>
                    ))}
                  </Select>
                ) : field.unit ? (
                  <UnitInput
                    controlSize="panel"
                    unit={field.unit}
                    id={id}
                    aria-label={fieldName(field)}
                    type="number"
                    disabled={disabled || !!unavailable}
                    value={value === undefined ? "" : String(value)}
                    aria-invalid={invalid}
                    aria-describedby={invalid ? errorId : undefined}
                    onChange={(event) =>
                      update(
                        field.key,
                        event.target.value !== "" ? Number(event.target.value) : event.target.value,
                      )
                    }
                  />
                ) : (
                  <TextInput
                    controlSize="panel"
                    className="w-full flex-1"
                    id={id}
                    aria-label={field.label}
                    type={field.type === "number" ? "number" : "text"}
                    disabled={disabled || !!unavailable}
                    value={value === undefined ? "" : String(value)}
                    aria-invalid={invalid}
                    aria-describedby={invalid ? errorId : undefined}
                    onChange={(event) =>
                      update(
                        field.key,
                        field.type === "number" && event.target.value !== ""
                          ? Number(event.target.value)
                          : event.target.value,
                      )
                    }
                  />
                )}
              </span>
              {unavailable || overridden || source || sourceOf(field.key) || mappings ? (
                // Facts first (availability, resolution, mapping), then the field's actions on
                // one wrapping row so adjacent actions never run together.
                <span
                  className={cx(
                    field.type === "boolean" ? inspectorFullWidthHelpClasses : inspectorHelpClasses,
                    "grid gap-1",
                  )}
                  data-slot="note"
                >
                  {unavailable ? <span>{unavailable}</span> : null}
                  {preview ? <DatabaseSettingResolution field={field.key} concise /> : null}
                  {source}
                  {(mappings && !mappings[field.key] && !unavailable) || overridden ? (
                    <span className={inspectorRowActionsClasses}>
                      {mappings && !mappings[field.key] && !unavailable ? (
                        <button className={inspectorActionLinkClasses} disabled={disabled}
                          type="button" aria-label={`Create and map input for ${fieldName(field)}`} onClick={() => createMapping(field.key)}>
                          Create and map input
                        </button>
                      ) : null}
                      {overridden ? (
                        <button
                          className={inspectorActionLinkClasses}
                          type="button"
                          disabled={disabled}
                          aria-label={`Remove inline fallback for ${fieldName(field)}`}
                          onClick={() => update(field.key, undefined)}
                        >
                          Remove inline fallback
                        </button>
                      ) : null}
                    </span>
                  ) : null}
                </span>
              ) : null}
            </div>
          );
        })}
      {extra}
    </div>
  );
  const logNames = preview && !preview.unavailable && preview.values ? ["postgresql", "upgrade", "iam-db-auth-error"] : ["postgresql", "upgrade"];
  const logLabel = (name: string) => name === "postgresql" ? "PostgreSQL logs" : name === "upgrade" ? "Upgrade logs" : "IAM authentication errors";
  const logActions = Object.hasOwn(authored, "logExports") || (mappings && !mappings.logExports);
  const logSupport = logActions || logExportSource || preview ? (
    <span className={cx(inspectorHelpClasses, "grid gap-1")} data-slot="note">
      {preview ? <DatabaseSettingResolution field="logExports" concise /> : null}
      {logExportSource}
      {logActions ? (
        <span className={inspectorRowActionsClasses}>
          {mappings && !mappings.logExports ? (
            <button type="button" className={inspectorActionLinkClasses} disabled={disabled}
              aria-label="Create and map input for Log exports" onClick={() => createMapping("logExports")}>
              Create and map input
            </button>
          ) : null}
          {Object.hasOwn(authored, "logExports") ? (
            <button type="button" className={inspectorActionLinkClasses} disabled={disabled} onClick={() => update("logExports", undefined)}>
              Remove inline log exports
            </button>
          ) : null}
        </span>
      ) : null}
    </span>
  ) : null;
  // Log exports are one setting: a composite field whose control is a switch per log, with the
  // setting's mapping and actions as its support row.
  const logFields = (
    <div className={inspectorWideFieldClasses} data-slot="field">
      <span className={inspectorLabelClasses} id={`${prefix}-logs`} data-slot="field-label">Log exports</span>
      <div className="grid min-w-0" role="group" aria-labelledby={`${prefix}-logs`}>
        {logNames.map((name) => (
          <div key={name} className="grid min-w-0 grid-cols-[minmax(0,1fr)_auto] items-center gap-3">
            <label className="min-w-0 text-label wrap-anywhere" htmlFor={`${prefix}-logs-${name}`}>{logLabel(name)}</label>
            <InspectorSwitch
              id={`${prefix}-logs-${name}`}
              label={logLabel(name)}
              disabled={disabled}
              checked={settings.logExports.includes(name)}
              onChange={(checked) =>
                update(
                  "logExports",
                  checked
                    ? [...settings.logExports, name]
                    : settings.logExports.filter((item) => item !== name),
                )
              }
            />
          </div>
        ))}
      </div>
      {logSupport}
    </div>
  );
  return (
    <>
      {/* The database's configuration is one Settings disclosure, as on workloads and gateways: it
          starts closed, keeps its pending-change status when closed, and opens on an error. */}
      <InspectorDisclosure
        title="Settings"
        status={settingsInvalid ? "invalid" : settingsModified ? "modified" : undefined}
        open={error || previewIssue ? true : undefined}
        data-slot="database-production-settings"
      >
        <div className="mb-3 grid min-w-0 gap-2" data-slot="database-settings-intro">
          <p className={inspectorNoteClasses} data-slot="database-policy-summary">
            Applies to production RDS. Development uses local PostgreSQL.
            {summaryUsesFallback ? " Values shown here are fallbacks where a parameter or override is mapped." : ""}
          </p>
          {hasParameters ? (
            <div className={inspectorRowActionsClasses}>
              <button type="button" className={inspectorActionLinkClasses} onClick={() => select(parametersId)}>
                Database parameters
              </button>
            </div>
          ) : null}
        </div>
        {preview ? <DatabaseSettingsTargetPicker /> : null}
        {error ? (
          <p
            id={`${prefix}-error`}
            className="mt-0 mb-2 text-refuse wrap-anywhere text-caption"
            role="alert"
          >
            {error}
          </p>
        ) : null}
        {previewIssue ? (
          <p id={`${prefix}-preview`} role="alert" className="mt-0 mb-2 text-refuse wrap-anywhere text-caption">
            {preview?.inputFile} preview. {previewIssue.message}
          </p>
        ) : null}
        {children}
        {groups.map((group) => (
          <InspectorDisclosure
            key={group.id}
            title={group.title}
            embedded
            className="border-t border-rule"
            open={
              error &&
              fields.some(
                (field) => field.group === group.id && error.includes(`settings.${field.key}`),
              )
                ? true
                : undefined
            }
            data-slot="database-policy-group"
          >
            <p className={inspectorIntroClasses}>{group.help}</p>
            {inputs(group.id, group.id === "maintenance" ? logFields : undefined)}
            {group.id === "resilience" && settings.multiAz && !database.settings.multiAz ? (
              <p className="mt-2 mb-0 text-caption">Multi-AZ upgrade staged. Review production synth before deploying.</p>
            ) : null}
            {group.id === "connections" ? (
              <p className="mt-3 mb-0 text-caption text-graphite" aria-live="polite" data-slot="database-paths">
                {connectionsUseFallback ? "With fallback settings, application traffic" : "Application traffic"} uses IAM {settings.proxyEnabled ? "via RDS Proxy" : "to the writer"}.
                Migrations connect directly to the writer. Opt-in reads use {settings.readReplicaCount
                  ? `${settings.readReplicaCount} ${settings.readReplicaCount === 1 ? "replica" : "replicas"}`
                  : "the writer"}.
              </p>
            ) : null}
        </InspectorDisclosure>
        ))}
      </InspectorDisclosure>
      <InspectorDisclosure title="Connection pool defaults" data-slot="database-pool-defaults">
        <SharedDefaults
          embedded
          families={["database"]}
          description="Limits apply per warm process and each writer or reader connection. Workloads can override them."
        />
      </InspectorDisclosure>
    </>
  );
}
