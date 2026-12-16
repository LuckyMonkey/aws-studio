import path from "node:path";
import { parseEnv } from "node:util";
import { inspectDatabaseSettings, type FrameworkDatabase } from "aws-studio/config/database";
import { readCdkContext, repositoryTargets } from "aws-studio/deploy/node";
import type { DatabaseSettingsProjection, DatabaseSettingsTarget } from "../shared/managed-database";
import type { ModeModel } from "../shared/model";
import { deploymentInputPath, inputText } from "./deployment-inputs";

export type DatabaseSettingsRequest = Pick<FrameworkDatabase, "settings" | "settingsInputs">;
export type PreviewDatabaseInputs = (text: string) => DatabaseSettingsProjection | undefined;

export function databaseTargetInputs(root: string): readonly { name: string; inputFile?: string }[] {
  try {
    return repositoryTargets(root).filter(target => target.mode === "prod").map(target => {
      const configured = target.inputs ?? deploymentInputPath("prod");
      const inputFile = path.relative(root, path.resolve(root, configured)).replaceAll("\\", "/");
      const withinProject = inputFile && inputFile !== ".." && !inputFile.startsWith("../")
        && !path.isAbsolute(inputFile) && !path.isAbsolute(configured);
      return { name: target.name, inputFile: withinProject ? inputFile : undefined };
    });
  } catch { return []; }
}

/** Resolve serialized declaration data with the Studio installation, where private inputs stay. */
export function databaseSettingsPreview(
  sourceRoot: string,
  request: DatabaseSettingsRequest,
  productionInputs?: string,
): DatabaseSettingsProjection {
  const inputFile = deploymentInputPath("prod");
  const unavailable = (file: string, required: boolean, name?: string) => ({
    inputFile: file,
    issue: { settings: [] as const, message: required
      ? `Could not read PostgreSQL settings for ${name}. Check the target’s repository input file and CDK context.`
      : `Could not read PostgreSQL settings from cdk-app/cdk.json and ${file}.` },
  });
  let context: Record<string, unknown> | undefined;
  try { context = readCdkContext(sourceRoot); } catch { /* Report a safe diagnostic per preview. */ }
  const project = (file: string | undefined, required: boolean, name?: string): Omit<DatabaseSettingsTarget, "name"> => {
    if (!file || !context) return unavailable(file ?? "Declared inputs", required, name);
    try {
      const text = file === inputFile && productionInputs !== undefined ? productionInputs : inputText(sourceRoot, file);
      if (text === undefined && required) return unavailable(file, required, name);
      const result = inspectDatabaseSettings({
        getContext: key => context[key],
        env: parseEnv(text ?? ""),
        defaults: request.settings,
        inputs: request.settingsInputs,
      });
      return { inputFile: file, sources: result.sources, values: result.values, issue: result.issue };
    } catch { return unavailable(file, required, name); }
  };
  const conventional = project(inputFile, false);
  const targets: DatabaseSettingsTarget[] = databaseTargetInputs(sourceRoot).map(({ name, inputFile: file }) => ({
    name, ...project(file, file !== inputFile, name),
  }));
  const { sources, ...preview } = conventional;
  return { settingSources: sources, settingsPreview: preview, ...(targets.length ? { settingsTargets: targets } : {}) };
}

export function databaseInputReviewIssue(preview: PreviewDatabaseInputs, before: string, after: string): string | undefined {
  const proposed = preview(after);
  const issue = proposed?.settingsPreview?.issue;
  if (!issue) return undefined;
  const previous = preview(before);
  const previousValues = parseEnv(before);
  const proposedValues = parseEnv(after);
  const changedWinner = issue.settings.some(field => {
    const variable = proposed.settingSources?.[field]?.variable;
    return variable && previousValues[variable] !== proposedValues[variable];
  });
  const previousIssue = previous?.settingsPreview?.issue;
  if (changedWinner || JSON.stringify(issue) !== JSON.stringify(previousIssue)) {
    return `${issue.message} Conventional production preview uses ${proposed.settingsPreview!.inputFile}.`;
  }
  return undefined;
}

/** Existing preview errors leave unrelated source changes reviewable. */
export function databaseSettingsReviewIssue(proposed: ModeModel, previous: ModeModel): string | undefined {
  const database = proposed.managedDatabase;
  if (!database) return undefined;
  const before = previous.managedDatabase;
  const unchanged = before?.id === database.id && JSON.stringify([before.authored, before.settingsInputs]) ===
    JSON.stringify([database.authored, database.settingsInputs]);
  const previews = database.settingsTargets?.length ? database.settingsTargets
    : database.settingsPreview ? [{ name: undefined, ...database.settingsPreview, sources: database.settingSources }] : [];
  for (const preview of previews) {
    if (!preview.issue) continue;
    const previousIssue = preview.name ? before?.settingsTargets?.find(target => target.name === preview.name)?.issue : before?.settingsPreview?.issue;
    const inputsUnchanged = preview.issue.settings.every(field => {
      const resource = preview.sources?.[field]?.input;
      if (!resource) return true;
      const parameter = (model: ModeModel) => {
        const input = model.resources.find(item => item.id === resource);
        return input && [input.authoredValue, input.fromEnv, input.default, input.values, input.absent];
      };
      return JSON.stringify(parameter(proposed)) === JSON.stringify(parameter(previous));
    });
    if (unchanged && inputsUnchanged && JSON.stringify(preview.issue) === JSON.stringify(previousIssue)) continue;
    return `${preview.issue.message} ${preview.name ? `Production target ${preview.name}` : "Conventional production preview"} uses ${preview.inputFile}.`;
  }
  return undefined;
}
