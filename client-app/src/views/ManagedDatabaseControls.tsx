import { sourceEditBlocked } from "../editing-state";
import { FRAMEWORK_INPUT_GROUPS } from "../../shared/deployment-inputs";
import { InspectorDisclosure, InspectorSection, InspectorSwitch } from "./InspectorUI";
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
  const prefix = useId();
  const database = model.managedDatabase;
  if (!database) return null;
  const productionDatabase = snapshot.models.prod.managedDatabase;
  const preview = productionDatabase?.id === database.id ? productionDatabase : undefined;
  const previewIssue = preview?.settingsPreview?.issue;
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
  const disabled = sourceEditBlocked({ draftState, draft, model, live });
  const inputNames = new Set<string>(Object.values(DATABASE_SETTING_INPUTS));
  const overrideFile = productionResources.find(resource => resource.deploymentFile?.mode === "prod")?.deploymentFile;
  const overrides = overrideFile?.entries.filter(entry => entry.status === "configured" && !entry.notRead && inputNames.has(entry.name)) ?? [];
  const overrideNames = new Set(overrides.map(entry => entry.name));
  const sourceOf = (field: keyof DatabaseSettings) => preview?.settingSources?.[field];
  const usesExternalSource = (field: keyof DatabaseSettings) => {
    const selected = sourceOf(field);
    return selected ? ["context", "override", "mapping"].includes(selected.kind)
      || mappings?.[field] !== productionDatabase?.settingsInputs?.[field] && !!mappings?.[field]
      : !!mappings?.[field] || overrideNames.has(DATABASE_SETTING_INPUTS[field]);
  };
  const settingSource = (field: keyof DatabaseSettings) => {
    const mapping = mappings?.[field];
    const selected = sourceOf(field);
    const variable = selected?.variable ?? DATABASE_SETTING_INPUTS[field];
    const override = selected ? selected.kind === "override" : overrideNames.has(variable);
    const context = selected?.kind === "context" ? selected.contextKey : undefined;
    const mappedFallback = selected?.input === mapping && (selected?.kind === "literal" || selected?.kind === "default");
    if (!mapping && !override && !context) return null;
    return (
      <span data-slot="database-setting-source">
        {mapping ? (
          <span className="block">
            {mappedFallback ? "Unset mapping" : "Mapped input"}{" "}
            <button type="button" className={buttonClasses({ variant: "link", className: "wrap-anywhere" })} onClick={() => select(mapping)}>
              {mapping.replace(/^resource:/, "")}
            </button>
          </span>
        ) : null}
        {override ? (
          <span className="block">
            CDK override{" "}
            <button type="button" className={buttonClasses({ variant: "link", className: "wrap-anywhere" })} onClick={() => openEnvironmentVariable(select, "prod", variable)}>
              {variable}
            </button>
          </span>
        ) : null}
        {context ? <span className="block">CDK context override <code>{context}</code></span> : null}
      </span>
    );
  };
  const logExportSource = settingSource("logExports");
  const connectionsUseFallback = usesExternalSource("proxyEnabled") || usesExternalSource("readReplicaCount");
  const summaryUsesFallback = (["engineVersion", "instanceClass", "allocatedStorage", "maxAllocatedStorage"] as const).some(usesExternalSource);
  const update = (key: keyof DatabaseSettings, value: unknown) => {
    const next = { ...authored } as Record<string, unknown>;
    if (value === undefined || value === "") delete next[key];
    else next[key] = value;
    draft.setDatabase(database.id, next as DatabaseSettingsInput);
  };
  const inputs = (group: Group) => (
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
              {unavailable || overridden || source ? (
                <span
                  className={
                    field.type === "boolean" ? inspectorFullWidthHelpClasses : inspectorHelpClasses
                  }
                  data-slot="note"
                >
                  {unavailable ? <span>{unavailable} </span> : null}
                  {source}
                  {overridden ? (
                    <button
                      className={cx(buttonClasses({ variant: "link" }), "text-caption")}
                      type="button"
                      disabled={disabled}
                      aria-label={`Use framework default for ${fieldName(field)}`}
                      onClick={() => update(field.key, undefined)}
                    >
                      Use default
                    </button>
                  ) : null}
                </span>
              ) : null}
            </div>
          );
        })}
    </div>
  );
  return (
    <>
      <InspectorSection
        title="Production RDS"
        data-slot="database-production-settings"
        actions={hasParameters ? (
          <button type="button" className={buttonClasses({ variant: "link", size: "compact" })} onClick={() => select(parametersId)}>
            Database parameters
          </button>
        ) : undefined}
      >
        <p className="mt-0 mb-3 text-caption text-graphite" data-slot="database-policy-summary">
          {summaryUsesFallback ? "Inline fallback · " : ""}
          PostgreSQL {settings.engineVersion} · {settings.instanceClass} ·{" "}
          {settings.allocatedStorage}
          {settings.maxAllocatedStorage > settings.allocatedStorage ? `–${settings.maxAllocatedStorage}` : ""} GiB
        </p>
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
            {preview?.settingsPreview?.inputFile} preview. {previewIssue.message}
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
            <p className="mt-0 mb-2 text-caption text-graphite">{group.help}</p>
            {inputs(group.id)}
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
            {group.id === "maintenance" ? (
              <>
                <div data-slot="fields">
                  {(["postgresql", "upgrade"] as const).map((name) => (
                    <div className={inspectorSwitchFieldClasses} key={name} data-slot="field">
                      <label
                        className={inspectorLabelClasses}
                        htmlFor={`${prefix}-logs-${name}`}
                        data-slot="field-label"
                      >
                        {name === "postgresql" ? "PostgreSQL logs" : "Upgrade logs"}
                      </label>
                      <span className={inspectorControlClasses} data-slot="control">
                        <InspectorSwitch
                          id={`${prefix}-logs-${name}`}
                          label={name === "postgresql" ? "PostgreSQL logs" : "Upgrade logs"}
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
                      </span>
                    </div>
                  ))}
              </div>
              {Object.hasOwn(authored, "logExports") ? (
                <button
                  className={cx(buttonClasses({ variant: "link" }), "text-caption")}
                  disabled={disabled}
                  onClick={() => update("logExports", undefined)}
                >
                  Use framework default for log exports
                </button>
              ) : null}
              {logExportSource ? <div className="text-caption text-graphite">{logExportSource}</div> : null}
            </>
          ) : null}
        </InspectorDisclosure>
        ))}
      </InspectorSection>
      <InspectorDisclosure title="Connection pool defaults" data-slot="database-pool-defaults">
        <SharedDefaults
          embedded
          families={["database"]}
          title="Per-process pools"
          description="Limits apply per warm process and each writer or reader connection. Workloads can override them."
        />
      </InspectorDisclosure>
    </>
  );
}
