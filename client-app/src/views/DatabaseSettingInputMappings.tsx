import { useId, useState } from "react";
import type { DatabaseSettings } from "aws-studio/config/database";
import type { DatabaseSettingInputMappings } from "../../shared/managed-database";
import { inspectorLabelClasses } from "../inspector-ui";
import { Select } from "../ui/FormControls";
import { InspectorDisclosure } from "./InspectorUI";

export interface DatabaseSettingOption {
  readonly key: keyof DatabaseSettings;
  readonly label: string;
}

interface DatabaseSettingInputMappingsProps {
  readonly fields: readonly DatabaseSettingOption[];
  readonly resources: readonly { readonly id: string; readonly label: string }[];
  readonly mappings: DatabaseSettingInputMappings;
  readonly disabled: boolean;
  readonly change: (field: keyof DatabaseSettings, resource: string | undefined) => void;
}

export function DatabaseSettingInputMappings({ fields, resources, mappings, disabled, change }: DatabaseSettingInputMappingsProps) {
  const prefix = useId();
  const [newField, setNewField] = useState<keyof DatabaseSettings>();
  const mapped = fields.filter(field => mappings[field.key]);
  const unmapped = fields.filter(field => !mappings[field.key]);
  const adding = unmapped.find(field => field.key === newField);
  const inputOptions = resources.map(resource => <option key={resource.id} value={resource.id}>{resource.label}</option>);
  return (
    <InspectorDisclosure title="Input mappings" count={mapped.length || undefined} data-slot="database-setting-inputs">
      <p className="mt-0 mb-3 text-caption text-graphite">Map a production setting to a public input. The setting’s value serves as its fallback.</p>
      <div className="grid gap-3">
        {mapped.map(field => {
          const source = mappings[field.key]!;
          const known = resources.some(resource => resource.id === source);
          return <div key={field.key} className="grid gap-1.5">
            <label htmlFor={`${prefix}-${field.key}`} className={inspectorLabelClasses}>{field.label}</label>
            <Select id={`${prefix}-${field.key}`} controlSize="panel" aria-label={`${field.label} input`}
              disabled={disabled} value={source} onChange={event => change(field.key, event.target.value || undefined)}>
              <option value="">Use setting value</option>
              {!known ? <option value={source}>{source.replace(/^resource:/, "")} · unavailable</option> : null}
              {inputOptions}
            </Select>
          </div>;
        })}
        {unmapped.length && resources.length ? <>
          <div className="grid gap-1.5">
            <label className={inspectorLabelClasses} htmlFor={`${prefix}-setting`}>Add input mapping</label>
            <Select id={`${prefix}-setting`} controlSize="panel" disabled={disabled} value={adding?.key ?? ""}
              onChange={event => setNewField(unmapped.find(field => field.key === event.target.value)?.key)}>
              <option value="">Choose a setting</option>
              {unmapped.map(field => <option key={field.key} value={field.key}>{field.label}</option>)}
            </Select>
          </div>
          {adding ? <div className="grid gap-1.5">
            <label className={inspectorLabelClasses} htmlFor={`${prefix}-input`}>Public input</label>
            <Select id={`${prefix}-input`} controlSize="panel" disabled={disabled} value=""
              onChange={event => {
                if (event.target.value) {
                  change(adding.key, event.target.value);
                  setNewField(undefined);
                }
              }}>
              <option value="">Choose an input</option>
              {inputOptions}
            </Select>
          </div> : null}
        </> : null}
        {!resources.length ? <p className="m-0 text-caption text-graphite">Add a public input for production to create a mapping.</p> : null}
      </div>
    </InspectorDisclosure>
  );
}
