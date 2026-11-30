import { useId, useState } from "react";
import { DATABASE_SETTING_INPUTS, type DatabaseSettings } from "aws-studio/config/database";
import { FRAMEWORK_INPUT_GROUPS } from "../../shared/deployment-inputs";
import { databaseSettingInputResource } from "../../shared/managed-database";
import type { ModelResource } from "../../shared/model";
import { databaseSettingOptions } from "../database-settings-presentation";
import { sourceEditBlocked } from "../editing-state";
import { openEnvironmentVariable } from "../environment-variable-link";
import { resourceIcon } from "../icons";
import { inspectorHeaderClasses, inspectorLabelClasses, inspectorNoteClasses, inspectorRelationListClasses } from "../inspector-ui";
import { displayName } from "../naming";
import { useStudio } from "../studio";
import { buttonClasses } from "../ui/Button";
import { Select } from "../ui/FormControls";
import { DatabaseSettingInputMappings } from "./DatabaseSettingInputMappings";
import { Description } from "./Description";
import { EntityIcon } from "./EntityIcon";
import { EntityName } from "./EntityName";
import { InspectorDisclosure, InspectorKind, InspectorResourceRow, InspectorSection } from "./InspectorUI";

const parameterGroup = "database";

/** Source settings and reusable public inputs for the production database. */
export function DatabaseParameters({ resource }: { readonly resource: ModelResource }) {
  const { snapshot, model, draft, draftState, live, select, setMode } = useStudio();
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
  const overridePath = database?.settingsPreview?.inputFile ?? overrideFile?.path ?? "cdk-app/.env.prod";
  const overrideNames = new Set<string>(Object.values(DATABASE_SETTING_INPUTS));
  const overrides = overrideFile?.entries.filter(entry => entry.status === "configured" && !entry.notRead && overrideNames.has(entry.name)) ?? [];
  const overrideVariable = overrideSetting ? DATABASE_SETTING_INPUTS[overrideSetting] : undefined;
  const openParameter = (input: ModelResource) => {
    if (model.resources.some(resource => resource.id === input.id && !resource.absent)) select(input.id);
    else setMode("prod", () => select(input.id));
  };
  return (
    <>
      <header className={inspectorHeaderClasses}>
        <InspectorKind>Production settings</InspectorKind>
        <EntityName entity={resource.id} fallback={FRAMEWORK_INPUT_GROUPS.database.title} icon="group" />
        {database ? (
          <button type="button" className={buttonClasses({ variant: "link" })} onClick={() => {
            const id = `database:${database.id}`;
            if (model.managedDatabase?.id === database.id) select(id);
            else setMode("prod", () => select(id));
          }}>
            View application database
          </button>
        ) : null}
      </header>
      {snapshot.descriptions.values[resource.id] ? <Description entity={resource.id} /> : null}
      <InspectorSection title="Public parameters" data-slot="database-public-parameters"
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
                  icon={<EntityIcon icon={resourceIcon(input)} size={24} />}
                  title={<button type="button" className={buttonClasses({ variant: "link", className: "wrap-anywhere text-left" })}
                    onClick={() => openParameter(input)}>{name}</button>}>
                  {input.absent ? <span>Unavailable in production</span> : input.fromEnv ? (
                    <>
                      <button type="button" className={buttonClasses({ variant: "link", className: "wrap-anywhere text-left" })}
                        aria-label={`Edit ${input.fromEnv} in ${overridePath}`}
                        onClick={() => openEnvironmentVariable(select, "prod", input.fromEnv)}>
                        <code>{input.fromEnv}</code> in <code>{overridePath}</code>
                      </button>
                      {input.default !== undefined ? <span>Default · {input.default}</span> : null}
                    </>
                  ) : <span>Source value{input.authoredValue === undefined ? "" : ` · ${input.authoredValue}`}</span>}
                  <span>{settings?.length ? `Maps to ${settings.join(", ")}` : "No RDS mapping"}</span>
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
        <InspectorDisclosure title="Deployment overrides">
          <p className={inspectorNoteClasses}>Preview of <code>{overridePath}</code>. Deployment review uses the selected target’s CDK context and input file.</p>
          {database.settingsPreview?.issue ? (
            <p role="alert" className="mt-0 mb-2 text-refuse wrap-anywhere text-caption">{database.settingsPreview.issue.message}</p>
          ) : null}
          <div className="grid min-w-0 gap-2">
            <button type="button" className={buttonClasses({ variant: "link", className: "justify-self-start wrap-anywhere" })}
              onClick={() => openEnvironmentVariable(select, "prod")}>
              Open {overridePath}
            </button>
            <label className={inspectorLabelClasses} htmlFor={overrideSelect}>Setting to override</label>
            <Select id={overrideSelect} controlSize="panel" value={overrideSetting ?? ""}
              onChange={event => setOverrideSetting(databaseSettingOptions.find(setting => setting.key === event.target.value)?.key)}>
              <option value="">Choose a setting</option>
              {databaseSettingOptions.map(setting => <option key={setting.key} value={setting.key}>{setting.label}</option>)}
            </Select>
            {overrideVariable ? (
              <button type="button" className={buttonClasses({ variant: "link", className: "justify-self-start wrap-anywhere" })}
                onClick={() => openEnvironmentVariable(select, "prod", overrideVariable)}>
                {overrideVariable}
              </button>
            ) : null}
          </div>
          {overrides.length ? (
            <ul className="mb-0 mt-2 pl-4 text-caption">
              {overrides.map(entry => (
                <li key={entry.name}>
                  <button type="button" className={buttonClasses({ variant: "link", className: "wrap-anywhere" })}
                    onClick={() => openEnvironmentVariable(select, "prod", entry.name)}>
                    {entry.name}
                  </button>
                </li>
              ))}
            </ul>
          ) : null}
        </InspectorDisclosure>
      ) : <p className={inspectorNoteClasses}>Production RDS is not declared.</p>}
    </>
  );
}
