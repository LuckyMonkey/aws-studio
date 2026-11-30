import { createRequire } from "node:module";
import path from "node:path";
import { parseEnv } from "node:util";
import type * as DatabaseModule from "aws-studio/config/database";
import { readCdkContext } from "aws-studio/deploy/node";
import type { DatabaseSettingsProjection } from "../shared/managed-database";
import type { ModeModel } from "../shared/model";
import { deploymentInputPath, inputText } from "./deployment-inputs";
import { projectExport, readProjectRelease } from "./project-release";

export type DatabaseSettingsRequest = Pick<DatabaseModule.FrameworkDatabase, "settings" | "settingsInputs">;
export type PreviewDatabaseInputs = (text: string) => DatabaseSettingsProjection | undefined;
type InspectSettings = typeof DatabaseModule.inspectDatabaseSettings;
const installedResolvers = new Map<string, { version: string; inspect: InspectSettings }>();

function installedResolver(root: string): InspectSettings | undefined {
  const release = readProjectRelease(root);
  if (!release) return undefined;
  const previous = installedResolvers.get(root);
  if (previous?.version === release.version) return previous.inspect;
  // Studio can activate a reviewed pin at the same physical module paths.
  // Retire only that project's config modules before loading the new resolver.
  const projectRequire = createRequire(path.join(root, "package.json"));
  const entry = projectExport(root, "config/database");
  const configDirectory = path.dirname(entry);
  for (const resolved of Object.keys(projectRequire.cache)) {
    const relative = path.relative(configDirectory, resolved);
    if (relative && relative !== ".." && !relative.startsWith(`..${path.sep}`)
      && !path.isAbsolute(relative) && relative.split(path.sep)[0] !== "node_modules") {
      delete projectRequire.cache[resolved];
    }
  }
  const { inspectDatabaseSettings } = projectRequire(entry) as typeof DatabaseModule;
  if (typeof inspectDatabaseSettings !== "function") return undefined;
  installedResolvers.set(root, { version: release.version, inspect: inspectDatabaseSettings });
  return inspectDatabaseSettings;
}

/** Keep authored inputs in the host and send only resolver provenance back to the evaluator. */
export function databaseSettingsPreview(
  sourceRoot: string,
  issuerRoot: string,
  request: DatabaseSettingsRequest,
  productionInputs?: string,
): DatabaseSettingsProjection | undefined {
  let inspect: InspectSettings | undefined;
  try { inspect = installedResolver(issuerRoot); }
  catch { return undefined; }
  // Older admitted releases still expose their authored settings and mapping references.
  if (!inspect) return undefined;
  const inputFile = deploymentInputPath("prod");
  try {
    const context = readCdkContext(sourceRoot);
    const env = parseEnv(productionInputs ?? inputText(sourceRoot, inputFile) ?? "");
    const result = inspect({
      getContext: key => context[key],
      env,
      defaults: request.settings,
      inputs: request.settingsInputs,
    });
    return {
      settingSources: result.sources,
      settingsPreview: { inputFile, ...(result.issue ? { issue: result.issue } : {}) },
    };
  } catch {
    return {
      settingsPreview: {
        inputFile,
        issue: { settings: [], message: `Could not read PostgreSQL settings from cdk-app/cdk.json and ${inputFile}.` },
      },
    };
  }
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
  const preview = database?.settingsPreview;
  if (!database || !preview?.issue) return undefined;
  const before = previous.managedDatabase;
  const unchanged = before?.id === database.id
    && JSON.stringify([before.authored, before.settingsInputs, before.settingsPreview?.issue]) ===
      JSON.stringify([database.authored, database.settingsInputs, preview.issue]);
  if (unchanged && preview.issue.settings.every(field => {
    const resource = database.settingSources?.[field]?.input;
    if (!resource) return true;
    const parameter = (model: ModeModel) => {
      const input = model.resources.find(item => item.id === resource);
      return input && [input.authoredValue, input.fromEnv, input.default, input.values, input.absent];
    };
    return JSON.stringify(parameter(proposed)) === JSON.stringify(parameter(previous));
  })) return undefined;
  return `${preview.issue.message} Conventional production preview uses ${preview.inputFile}.`;
}
