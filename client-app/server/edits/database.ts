import ts from "typescript";
import path from "node:path";
import { locateConfigSource } from "aws-studio/source-index";
import { databaseConsumers, databaseSettingInputResource, readDatabaseDraft, readDatabasePlacementDraft, type DatabaseEdit, type DatabasePlacementEdit, type ManagedDatabaseModel } from "../../shared/managed-database";
import type { StudioState } from "../snapshot";
import type { ModelResource } from "../../shared/model";
import { SourceFiles } from "../source";
import { locateManagedDatabase } from "../source/database";
import { findProperty, hasComments, literalKey, literalValue, unwrap } from "../source/syntax";
import { assertWritable, toRelative } from "../files";
import { setProperty } from "./creation";
import { removeProperty } from "./splice";
import { EditError } from "aws-studio/source/io";
import { importedVpc } from "../source/networks";
import { importVpc, planPlacement, pruneUnusedVpcImports } from "./networks";
import { addResourceImport, resourceAlias } from "./resource-alias";
import { insertExpression } from "../resources-source";

function literalSettings(object: ts.ObjectLiteralExpression): Record<string, unknown> {
  const settings: Record<string, unknown> = Object.create(null);
  for (const property of object.properties) {
    const key = literalKey(property);
    if (!ts.isPropertyAssignment(property) || ts.isComputedPropertyName(property.name) || key === undefined || Object.hasOwn(settings, key)) throw new EditError(422, "Database settings use a spread, computed key or duplicate. Make each option a literal in source before editing it.");
    const value = unwrap(property.initializer);
    if (ts.isArrayLiteralExpression(value)) {
      if (value.elements.some(element => !ts.isStringLiteral(element))) throw new EditError(422, `Database settings.${key} is computed. Make it a literal in source before editing it.`);
      settings[key] = value.elements.map(element => (element as ts.StringLiteral).text);
    } else {
      const literal = literalValue(value);
      if (!literal) throw new EditError(422, `Database settings.${key} is computed. Make it a literal in source before editing it.`);
      settings[key] = literal.value;
    }
  }
  return settings;
}

function sameSettings(left: object, right: object): boolean {
  const entries = new Set([...Object.keys(left), ...Object.keys(right)]);
  const before = left as Record<string, unknown>, after = right as Record<string, unknown>;
  return [...entries].every(key => JSON.stringify(before[key]) === JSON.stringify(after[key]));
}

function isCatalogInput(value: ts.Expression, source: ts.SourceFile, alias: string, parts: readonly string[]): boolean {
  let expression = unwrap(value);
  for (const part of [...parts].reverse()) {
    if (ts.isPropertyAccessExpression(expression) && !expression.questionDotToken && expression.name.text === part) expression = unwrap(expression.expression);
    else if (ts.isElementAccessExpression(expression) && !expression.questionDotToken && ts.isStringLiteral(expression.argumentExpression) && expression.argumentExpression.text === part) expression = unwrap(expression.expression);
    else return false;
  }
  return expression.getText(source) === alias;
}

function writeSettingInputs(root: string, state: StudioState, file: string, text: string, files: SourceFiles, known: readonly ManagedDatabaseModel[], desired: NonNullable<DatabaseEdit["settingsInputs"]>, createdInput?: ModelResource): string {
  const previous = known[0]?.settingsInputs;
  if (!previous || known.some(model => !model.settingsInputs || model.provisioning !== "framework")) {
    throw new EditError(422, "Review the framework upgrade and transition to provisioned RDS before mapping database settings to inputs.");
  }
  if (known.some(model => !sameSettings(model.settingsInputs!, previous))) throw new EditError(422, "Database input mappings differ across modes. Edit the owning declaration in source.");
  const before = previous as Record<string, string>, after = desired as Record<string, string>;
  const keys = [...new Set([...Object.keys(before), ...Object.keys(after)])].filter(key => before[key] !== after[key]);
  if (!keys.length) return text;
  const catalog = locateConfigSource(path.join(root, "framework.config.ts"), { repositoryRoot: root, host: files.withText(file, text).host() });
  const { alias, imported } = resourceAlias(root, file, files.withText(file, text).get(file), text, "inputs", catalog);
  for (const key of keys) {
    const destination = after[key];
    const resource = destination && (state.snapshot.models.prod.resources.find(item => item.id === destination)
      ?? (createdInput?.id === destination ? createdInput : undefined));
    if (destination && (!resource || !databaseSettingInputResource(resource))) throw new EditError(422, `Database settingsInputs.${key} requires a public input declared for production.`);
    const location = locateManagedDatabase(root, files.withText(file, text));
    if (!location) throw new EditError(422, "The database declaration cannot be located after editing.");
    const found = findProperty(location.object, "settingsInputs");
    if (found.spread || (found.property && !ts.isPropertyAssignment(found.property))) throw new EditError(422, "Database input mappings are computed. Edit them in source.");
    const object = found.property ? unwrap(found.property.initializer) : undefined;
    const next = resource ? `${alias}${resource.path.map(part => `.${part}`).join("")}` : undefined;
    if (!object) {
      if (before[key] || !next) throw new EditError(409, "The database input mappings changed since this snapshot. Refresh Studio before editing them.");
      text = insertExpression(text, location.source, location.object, ["settingsInputs"], `{ ${key}: ${next} }`);
      continue;
    }
    if (!ts.isObjectLiteralExpression(object) || object.properties.some(property => !ts.isPropertyAssignment(property) || ts.isComputedPropertyName(property.name))) throw new EditError(422, "Database input mappings must be direct catalog references in a literal object.");
    const matching = object.properties.filter(property => literalKey(property) === key);
    const property = matching[0];
    if (matching.length > 1 || !(before[key] ? property && ts.isPropertyAssignment(property) : !property)) throw new EditError(409, "The database input mappings changed since this snapshot. Refresh Studio before editing them.");
    if (property && ts.isPropertyAssignment(property)) {
      const input = property.initializer, parts = before[key]!.slice("resource:".length).split(".");
      if (!imported || !isCatalogInput(input, location.source, alias, parts) || hasComments(input.getText(location.source))) {
        throw new EditError(422, `Database settingsInputs.${key} is computed or has comments. Edit it in source.`);
      }
      text = next === undefined
        ? removeProperty(text, location.source, object, property)
        : text.slice(0, input.getStart(location.source)) + next + text.slice(input.end);
    } else if (next !== undefined) text = insertExpression(text, location.source, object, [key], next);
  }
  if (!imported) return addResourceImport(root, file, text, alias, "inputs", catalog);
  // Remove only the exact one-line import Studio adds and only when it has no remaining uses.
  if (!Object.keys(after).length && /^[A-Za-z][A-Za-z0-9]*$/.test(alias)) {
    const prefix = addResourceImport(root, file, "", alias, "inputs", catalog);
    if (text.startsWith(prefix) && !new RegExp(`\\b${alias}\\b`).test(text.slice(prefix.length))) return text.slice(prefix.length);
  }
  return text;
}

/** Write declared defaults only; native stack/construct identities stay untouched. */
export function planDatabaseSettings(root: string, state: StudioState, id: string, settings: DatabaseEdit["settings"], files: SourceFiles, settingsInputs?: DatabaseEdit["settingsInputs"], createdInput?: ModelResource): { file: string; after: string } {
  const edit = readDatabaseDraft({ kind: "database", database: id, settings, settingsInputs });
  const models = Object.values(state.snapshot.models);
  const known = models.flatMap(model => model.managedDatabase?.id === id ? [model.managedDatabase] : []);
  if (!known.length) throw new EditError(404, "Unknown managed database declaration.");
  let located = locateManagedDatabase(root, files);
  if (!located || located.id !== id) throw new EditError(422, "The database must be an imported, exported defineDatabase declaration inside framework-config. Make its settings literal in source before editing them.");
  const file = assertWritable(root, toRelative(root, located.file));
  let text = files.text(file);
  // Editing a binding must not rewrite existing fallback expressions.
  if (edit.settingsInputs !== undefined && known.every(model => sameSettings(model.authored, edit.settings))) {
    return { file, after: writeSettingInputs(root, state, file, text, files, known, edit.settingsInputs, createdInput) };
  }
  const settingProperty = findProperty(located.object, "settings");
  if (settingProperty.spread || (settingProperty.property && !ts.isPropertyAssignment(settingProperty.property))) throw new EditError(422, "Database settings are computed. Make them a literal object in source before editing them.");
  const existing = settingProperty.property && ts.isPropertyAssignment(settingProperty.property) ? unwrap(settingProperty.property.initializer) : undefined;
  if (existing && !ts.isObjectLiteralExpression(existing)) throw new EditError(422, "Database settings are computed. Make them a literal object in source before editing them.");
  const authored = existing ? literalSettings(existing as ts.ObjectLiteralExpression) : {};
  for (const model of known) {
    const keys = [...new Set([...Object.keys(authored), ...Object.keys(model.authored)])].sort();
    if (keys.some(key => JSON.stringify(authored[key]) !== JSON.stringify(model.authored[key as keyof typeof model.authored]))) throw new EditError(409, "The database declaration changed since this snapshot. Refresh Studio before editing it.");
  }
  const desired = edit.settings as Record<string, unknown>;
  const keys = [...new Set([...Object.keys(authored), ...Object.keys(desired)])];
  for (const key of keys) {
    if (JSON.stringify(authored[key]) === JSON.stringify(desired[key])) continue;
    located = locateManagedDatabase(root, files.withText(file, text));
    if (!located) throw new EditError(422, "The database declaration cannot be located after editing.");
    const found = findProperty(located.object, "settings");
    const current = found.property && ts.isPropertyAssignment(found.property) ? unwrap(found.property.initializer) : undefined;
    if (!current) {
      text = setProperty(file, text, located.object, located.source, "settings", JSON.stringify(edit.settings));
      break;
    }
    if (!ts.isObjectLiteralExpression(current)) throw new EditError(422, "Database settings are computed. Edit them in source.");
    const property = findProperty(current, key).property;
    if (property && ts.isPropertyAssignment(property)) {
      if (hasComments(property.initializer.getText(located.source))) throw new EditError(422, `Database settings.${key} contains a source comment. Edit that setting in source to preserve the comment deliberately.`);
    }
    if (!Object.hasOwn(desired, key)) {
      if (property) text = removeProperty(text, located.source, current, property);
    } else text = setProperty(file, text, current, located.source, key, JSON.stringify(desired[key]));
  }
  return { file, after: edit.settingsInputs === undefined ? text : writeSettingInputs(root, state, file, text, files, known, edit.settingsInputs, createdInput) };
}

/** Coordinate declaration placement with every framework consumer. This never copies data or deploys. */
export function planDatabasePlacement(root: string, state: StudioState, raw: DatabasePlacementEdit, overrides: Map<string, string>): readonly string[] {
  const edit = readDatabasePlacementDraft(raw);
  const models = Object.values(state.snapshot.models);
  const known = models.flatMap(model => model.managedDatabase?.id === edit.database ? [model.managedDatabase] : []);
  const database = known[0];
  if (!database) throw new EditError(404, "Unknown managed database declaration.");
  if (known.length !== models.length || known.some(item => item.networkId !== database.networkId || item.subnet !== database.subnet || item.resource !== database.resource)) throw new EditError(422, "Database placement differs between environments. Reconcile its declaration in source before using coordinated placement.");
  if (known.some(item => item.consumers === undefined)) throw new EditError(422, "The database consumer index is unavailable. Restart Studio and review again.");
  if (models.some(model => !model.networks?.some(network => network.id === edit.vpc))) throw new EditError(422, "Select a VPC registered in both deployment graphs.");
  let files = new SourceFiles(overrides);
  let located = locateManagedDatabase(root, files);
  if (!located || located.id !== edit.database) throw new EditError(422, "Placement requires an imported, literal defineDatabase declaration. Edit computed placement in source.");
  const file = assertWritable(root, toRelative(root, located.file));
  const seen = new Set<string>();
  for (const property of located.object.properties) {
    const key = literalKey(property);
    if (!ts.isPropertyAssignment(property) || ts.isComputedPropertyName(property.name) || key === undefined || seen.has(key)) throw new EditError(422, "Database declaration properties must be unique, explicit assignments before changing placement.");
    seen.add(key);
  }
  let registry = locateConfigSource(path.join(root, "framework.config.ts"), { repositoryRoot: root, host: files.host() });
  const vpc = findProperty(located.object, "vpc").property;
  const subnet = findProperty(located.object, "subnet").property;
  if (!vpc || !ts.isPropertyAssignment(vpc) || importedVpc(file, located.source, vpc.initializer, registry) !== database.networkId || (subnet && (!ts.isPropertyAssignment(subnet) || !ts.isStringLiteral(unwrap(subnet.initializer)) || (unwrap(subnet.initializer) as ts.StringLiteral).text !== database.subnet))) throw new EditError(422, "The database placement is computed or changed since the snapshot. Refresh Studio or edit it in source.");
  for (const property of [vpc, subnet]) if (property && ts.isPropertyAssignment(property)) {
    if (hasComments(property.initializer.getText(located.source))) throw new EditError(422, "Database placement contains a source comment. Edit it in source to preserve that comment deliberately.");
  }
  let text = files.text(file);
  const imported = importVpc(file, text, edit.vpc, registry);
  text = imported.text;
  for (const [key, expression] of [["vpc", imported.symbol], ["subnet", JSON.stringify(edit.subnet)]] as const) {
    files = files.withText(file, text);
    located = locateManagedDatabase(root, files)!;
    const property = findProperty(located.object, key).property;
    if (property && ts.isPropertyAssignment(property)) text = text.slice(0, property.initializer.getStart(located.source)) + expression + text.slice(property.initializer.end);
    else text = setProperty(file, text, located.object, located.source, key, expression);
  }
  overrides.set(file, text);
  const affected = new Set([file]);
  const moved: string[] = [];
  if (edit.vpc !== database.networkId) for (const consumer of databaseConsumers(models, database.id)) {
    const targets = models.flatMap(model => model.targets.filter(target => target.ref === consumer.target));
    const target = targets[0];
    if (!target || target.placement.kind !== "vpc" || targets.some(item => item.placement.kind !== "vpc" || item.placement.subnet !== (target.placement as { subnet: string }).subnet)) throw new EditError(422, `The placement of ${consumer.target} differs between environments. Reconcile it in source before moving the database.`);
    const before = new Map(overrides);
    planPlacement(root, state, { target: target.ref, vpc: edit.vpc, subnet: target.placement.subnet }, overrides);
    for (const [changed, value] of overrides) if (before.get(changed) !== value) affected.add(changed);
    moved.push(target.ref);
  }
  files = new SourceFiles(overrides);
  registry = locateConfigSource(path.join(root, "framework.config.ts"), { repositoryRoot: root, host: files.host() });
  for (const changed of affected) overrides.set(changed, pruneUnusedVpcImports(changed, overrides.get(changed)!, registry));
  return moved;
}
