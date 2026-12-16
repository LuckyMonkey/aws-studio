import { useId, useState } from "react";
import { DATABASE_SETTING_INPUTS, type DatabaseSettings } from "aws-studio/config/database";
import { FRAMEWORK_INPUT_GROUPS } from "../../shared/deployment-inputs";
import { APPLICATION_DATABASE_TITLE, databaseSettingInputResource } from "../../shared/managed-database";
import type { ModelResource } from "../../shared/model";
import { databaseSettingOptions } from "../database-settings-presentation";
import { sourceEditBlocked } from "../editing-state";
import { openEnvironmentVariable } from "../environment-variable-link";
import { resourceIcon } from "../icons";
import {
  inspectorActionLinkClasses,
  inspectorHeaderClasses,
  inspectorHelpClasses,
  inspectorLabelClasses,
  inspectorNoteClasses,
  inspectorRelationListClasses,
  inspectorRowActionsClasses,
  inspectorSectionClasses,
  inspectorStackedFieldClasses,
} from "../inspector-ui";
import { displayName } from "../naming";
import { useStudio } from "../studio";
import { buttonClasses } from "../ui/Button";
import { Select } from "../ui/FormControls";
import { DatabaseSettingInputMappings } from "./DatabaseSettingInputMappings";
import { DatabaseSettingsTargetPicker, useDatabaseSettingsPreview } from "./DatabaseSettingsPreview";
import { Description } from "./Description";
import { EntityIcon } from "./EntityIcon";
import { EntityName } from "./EntityName";
import { InspectorDisclosure, InspectorFact, InspectorFacts, InspectorKind, InspectorResourceRow, InspectorSection } from "./InspectorUI";
import { Ownership } from "./Ownership";
import { OwnershipStatus } from "./ResourceStatus";
import { cx } from "../ui/classes";

const parameterGroup = "database";

/** Source settings and reusable public inputs for the production database. */
export function DatabaseParameters({ resource }: { readonly resource: ModelResource }) {
  const { snapshot, model, draft, draftState, live, select, setMode } = useStudio();
  const { target, preview, sources } = useDatabaseSettingsPreview();
  const overrideSelect = useId();
  const [overrideSetting, setOverrideSetting] = useState<keyof DatabaseSettings>();
  const prod = snapshot.models.prod;
  const database = prod.managedDatabase;
  const mappedInputs = database && model.managedDatabase?.id === database.id
    ? draft.databaseSettingsInputs(database.id) : database?.settingsInputs;
  const bindings = new Map<string, string[]>();
  for (const [setting, input] of Object.entries(mappedInputs ?? {})) {
    if (input === undefined) continue;
    const label = databaseSettingOptions.find(field => field.key === setting)?.label ?? setting;
    bindings.set(input, [...(bindings.get(input) ?? []), label]);
  }
  const parameters = prod.resources.filter(input => input.kind === "input"
    && (input.parent === `resource:${parameterGroup}` || bindings.has(input.id)));
  const canMap = database?.provisioning === "framework" && database.settingsInputs !== undefined;
  const blocked = sourceEditBlocked({ draftState, draft, model, live }) || !!prod.stale || prod.status === "error";
  const overrideFile = prod.resources.find(resource => resource.deploymentFile?.mode === "prod")?.deploymentFile;
  const conventionalPath = overrideFile?.path ?? "cdk-app/.env.prod";
  const overridePath = preview?.inputFile ?? conventionalPath;
  const conventional = overridePath === conventionalPath;
  const overrideNames = new Set<string>(Object.values(DATABASE_SETTING_INPUTS));
  const overrides = conventional ? overrideFile?.entries.filter(entry => entry.status === "configured" && !entry.notRead && overrideNames.has(entry.name)) ?? [] : [];
  const overrideVariable = overrideSetting ? DATABASE_SETTING_INPUTS[overrideSetting] : undefined;
  const openParameter = (input: ModelResource) => {
    if (model.resources.some(resource => resource.id === input.id && !resource.absent)) select(input.id);
    else setMode("prod", () => select(input.id));
  };
  return (
    <>
      {/* The same header grammar as every framework input group: type label and Dev | Prod pair,
          identity, ownership, then the database it configures as a fact. */}
      <header className={inspectorHeaderClasses}>
        <InspectorKind
          environments={{
            availability: { dev: false, prod: true },
            descriptions: { dev: "read from cdk-app/.env.dev", prod: "read from cdk-app/.env.prod" },
            unavailableDescription: "not read",
          }}
        >
          Framework input group
        </InspectorKind>
        <EntityName entity={resource.id} fallback={FRAMEWORK_INPUT_GROUPS.database.title} icon="group" />
        <OwnershipStatus entity={resource.id} />
        {database ? (
          <InspectorFacts>
            <InspectorFact label="Database">
              <button type="button" className={buttonClasses({ variant: "link" })} onClick={() => {
                const id = `database:${database.id}`;
                if (model.managedDatabase?.id === database.id) select(id);
                else setMode("prod", () => select(id));
              }}>
                {displayName(prod, `database:${database.id}`, APPLICATION_DATABASE_TITLE)}
              </button>
            </InspectorFact>
          </InspectorFacts>
        ) : null}
      </header>
      <Description entity={resource.id} />
      <Ownership entity={resource.id} />
      {preview ? <section className={inspectorSectionClasses}><DatabaseSettingsTargetPicker /></section> : null}
      <InspectorSection title="Public parameters" data-slot="database-public-parameters"
        description={<>Each parameter reads its variable from <code>{overridePath}</code>.</>}
        actions={canMap ? (
          <button type="button" className={buttonClasses({ variant: "quiet" })} disabled={blocked}
            onClick={() => draft.requestNavigation(() => draft.beginCreation("input", { group: parameterGroup, linkedToEnv: false }))}>
            Add parameter
          </button>
        ) : undefined}>
        {parameters.length ? (
          <ul className={inspectorRelationListClasses}>
            {parameters.map(input => {
              const settings = bindings.get(input.id);
              const name = displayName(prod, input.id, input.path.at(-1) ?? input.id);
              return (
                <InspectorResourceRow key={input.id} data-slot="database-public-parameter"
                  icon={<EntityIcon icon={resourceIcon(input)} size={26} />}
                  title={<button type="button" className={buttonClasses({ variant: "link", className: "wrap-anywhere text-left" })}
                    onClick={() => openParameter(input)}>{name}</button>}>
                  {input.absent ? <span>Unavailable in production</span> : input.fromEnv ? (
                    <>
                      {/* The file is named once, in the section description; rows name their variable. */}
                      {conventional ? <button type="button" className={buttonClasses({ variant: "link", className: "wrap-anywhere text-left" })}
                        aria-label={`Edit ${input.fromEnv} in ${overridePath}`}
                        onClick={() => openEnvironmentVariable(select, "prod", input.fromEnv)}>
                        <code>{input.fromEnv}</code>
                      </button> : <code>{input.fromEnv}</code>}
                      {input.default !== undefined ? <span>Default · {input.default}</span> : null}
                    </>
                  ) : <span>Source value{input.authoredValue === undefined ? "" : ` · ${input.authoredValue}`}</span>}
                  <span>{settings?.length ? `Maps to ${settings.join(", ")}` : "No RDS mapping"}</span>
                  {Object.entries(mappedInputs ?? {}).some(([field, id]) => {
                    const winner = sources?.[field as keyof DatabaseSettings];
                    return id === input.id && (winner?.kind === "override" || winner?.kind === "context");
                  }) ? <span>Shadowed by a target override</span> : null}
                </InspectorResourceRow>
              );
            })}
          </ul>
        ) : canMap ? <p className={inspectorNoteClasses}>Add a parameter or choose an existing source in Input mappings.</p> : <p className={inspectorNoteClasses}>No public database parameters are mapped.</p>}
      </InspectorSection>
      {canMap && database && mappedInputs ? (
        <DatabaseSettingInputMappings fields={databaseSettingOptions}
          resources={prod.resources.filter(databaseSettingInputResource).map(input => ({ id: input.id, label: input.path.join(".") }))}
          mappings={mappedInputs} disabled={blocked || model.managedDatabase?.id !== database.id}
          change={(field, input) => draft.setDatabaseSettingsInput(database.id, field, input)} />
      ) : null}
      {database ? (
        <InspectorDisclosure title="Deployment overrides" contentClassName="grid min-w-0 gap-3">
          <p className={inspectorNoteClasses}>Overrides in <code>{overridePath}</code>{target ? <> for <code>{target.name}</code></> : null}. Deployment review uses the selected target’s CDK context and input file.</p>
          {preview?.issue ? (
            <p role="alert" className="m-0 text-refuse wrap-anywhere text-caption">{preview.issue.message}</p>
          ) : null}
          {conventional ? <>
            <div className={inspectorRowActionsClasses}>
              <button type="button" className={cx(inspectorActionLinkClasses, "wrap-anywhere")}
                onClick={() => openEnvironmentVariable(select, "prod")}>
                Open {overridePath}
              </button>
            </div>
            <div className={inspectorStackedFieldClasses} data-slot="field">
              <label className={inspectorLabelClasses} htmlFor={overrideSelect}>Setting to override</label>
              <Select id={overrideSelect} controlSize="panel" className="w-full" value={overrideSetting ?? ""}
                onChange={event => setOverrideSetting(databaseSettingOptions.find(setting => setting.key === event.target.value)?.key)}>
                <option value="">Choose a setting</option>
                {databaseSettingOptions.map(setting => <option key={setting.key} value={setting.key}>{setting.label}</option>)}
              </Select>
              {overrideVariable ? (
                <span className={inspectorHelpClasses}>
                  Set{" "}
                  <button type="button" className={buttonClasses({ variant: "link", className: "wrap-anywhere" })}
                    onClick={() => openEnvironmentVariable(select, "prod", overrideVariable)}>
                    {overrideVariable}
                  </button>{" "}
                  in the file.
                </span>
              ) : null}
            </div>
          </> : <p className={inspectorNoteClasses}>Edit this target’s input file in your editor.</p>}
          {overrides.length ? (
            <div className="grid min-w-0 gap-1" data-slot="database-configured-overrides">
              <span className={inspectorLabelClasses}>Configured overrides</span>
              <div className={inspectorRowActionsClasses}>
                {overrides.map(entry => (
                  <button key={entry.name} type="button" className={cx(inspectorActionLinkClasses, "wrap-anywhere")}
                    onClick={() => openEnvironmentVariable(select, "prod", entry.name)}>
                    {entry.name}
                  </button>
                ))}
              </div>
            </div>
          ) : null}
        </InspectorDisclosure>
      ) : <p className={inspectorNoteClasses}>Production RDS is not declared.</p>}
    </>
  );
}
