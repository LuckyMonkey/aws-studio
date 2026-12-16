import { useId } from "react";
import type { DatabaseSettings } from "aws-studio/config/database";
import { inspectorLabelClasses } from "../inspector-ui";
import { useStudio } from "../studio";
import { Select } from "../ui/FormControls";

export function useDatabaseSettingsPreview() {
  const { snapshot, databaseTarget, setDatabaseTarget } = useStudio();
  const database = snapshot.models.prod.managedDatabase;
  const targets = database?.settingsTargets ?? [];
  const target = targets.find(entry => entry.name === databaseTarget) ?? targets[0];
  return {
    database,
    targets,
    target,
    setDatabaseTarget,
    preview: target ?? database?.settingsPreview,
    sources: target ? target.sources : database?.settingSources,
  };
}

export function DatabaseSettingsTargetPicker() {
  const id = useId();
  const { targets, target, preview, setDatabaseTarget } = useDatabaseSettingsPreview();
  if (!preview) return null;
  return (
    <div className="mb-3 grid gap-1.5 text-caption text-graphite" data-slot="database-settings-target">
      {targets.length > 1 ? (
        <div className="grid gap-1">
          <label htmlFor={id} className={inspectorLabelClasses}>Production target</label>
          <Select id={id} value={target?.name ?? ""} onChange={event => setDatabaseTarget(event.target.value)} controlSize="panel">
            {targets.map(entry => <option key={entry.name} value={entry.name}>{entry.name}</option>)}
          </Select>
        </div>
      ) : target ? <p className="m-0">Production target <code>{target.name}</code></p> : null}
      <p className="m-0">Saved configuration · <code>{preview.inputFile}</code></p>
      {preview.unavailable ? <p className="m-0" role="status">Target resolution requires a framework upgrade.</p> : null}
    </div>
  );
}

export function DatabaseSettingResolution({ field, concise = false }: { field: keyof DatabaseSettings; concise?: boolean }) {
  const { preview, sources } = useDatabaseSettingsPreview();
  const source = sources?.[field];
  if (!preview || !source) return null;
  if (preview.issue?.settings.includes(field)) {
    return concise ? <span className="block text-refuse">Invalid target setting</span> : <p className="m-0 text-refuse">{preview.issue.message}</p>;
  }
  const value = preview.values?.[field];
  const sourceName = source.kind === "context" ? `CDK context ${source.contextKey}`
    : source.kind === "override" ? `${source.variable} in ${preview.inputFile}`
    : source.kind === "mapping" ? `${source.input?.replace(/^resource:/, "")}${source.contextKey ? ` via CDK context ${source.contextKey}` : source.variable ? ` via ${source.variable}` : ""}`
    : source.kind === "literal" ? "Inline fallback" : "Framework default";
  const rendered = Array.isArray(value) ? value.join(", ") || "None" : value === true ? "On" : value === false ? "Off" : value;
  const privateValue = source.kind === "context" || source.kind === "override" || !!source.variable && source.kind === "mapping" || !!source.contextKey && source.kind === "mapping";
  return (
    <span className="block break-words" data-slot="database-setting-resolution">
      {rendered !== undefined ? <>Effective <strong>{rendered}</strong> · </> : privateValue ? "Effective value hidden · " : ""}
      {sourceName}
    </span>
  );
}
