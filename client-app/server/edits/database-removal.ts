import path from "node:path";
import { existsSync } from "node:fs";
import ts from "typescript";
import { EditError } from "aws-studio/source/io";
import { readSourceManifest } from "aws-studio/source/workspace";
import { databaseConsumers } from "../../shared/managed-database";
import { DESCRIPTION_FILE } from "../../shared/descriptions";
import { isDeveloperOwned } from "../../shared/framework-management";
import { DISPLAY_NAMES_FILE } from "../../shared/naming";
import { parseDescriptions } from "../descriptions";
import { assertWritable, toRelative } from "../files";
import { parseDisplayNames } from "../naming-metadata";
import type { StudioState } from "../snapshot";
import type { SourceFiles } from "../source";
import { locateManagedDatabase } from "../source/database";
import { referencesModule } from "../source/networks";
import { findProperty, unwrap } from "../source/syntax";
import { readStatefulSource, STATEFUL_SOURCE_FILE } from "../stateful-source";
import { objectCall } from "./creation";
import { removeWithComments } from "./comments";
import { removeStatement } from "./source-cleanup";
import { removeProperty } from "./splice";

export function planDatabaseRemoval(root: string, state: StudioState, id: string, files: SourceFiles) {
  const entity = `database:${id}`;
  const models = Object.values(state.snapshot.models);
  if (models.some(model => model.managedDatabase?.id !== id || model.managedDatabase.provisioning !== "framework" || !isDeveloperOwned(model, entity))) {
    throw new EditError(422, "Remove an application-owned RDS declaration provisioned by the framework in both environments.");
  }
  if (models.some(model => model.managedDatabase?.consumers === undefined)) throw new EditError(422, "Refresh Studio to load database consumers before removing RDS.");
  const consumers = databaseConsumers(models, id);
  if (consumers.length) throw new EditError(422, `Remove database access from these workloads first: ${consumers.map(consumer => consumer.target).join(", ")}.`);
  if (existsSync(path.join(root, STATEFUL_SOURCE_FILE))) {
    const policyFile = assertWritable(root, STATEFUL_SOURCE_FILE);
    const { value } = readStatefulSource(files.text(policyFile));
    if (value.prod?.database?.reference) throw new EditError(422, `Clear the retained database reference in ${STATEFUL_SOURCE_FILE} before removing the declaration.`);
  }

  const database = locateManagedDatabase(root, files);
  if (!database || database.id !== id) throw new EditError(422, "Remove the computed database selection in source.");
  const file = assertWritable(root, toRelative(root, database.file));
  const config = assertWritable(root, "framework.config.ts");
  const before = files.text(config);
  const { source, object } = objectCall(config, before, "defineFrameworkConfig");
  const property = findProperty(object, "database");
  const choice = property.property && (ts.isPropertyAssignment(property.property) ? unwrap(property.property.initializer) : ts.isShorthandPropertyAssignment(property.property) ? property.property.name : undefined);
  if (property.spread || !choice || !ts.isIdentifier(choice)) throw new EditError(422, "Remove the computed database selection in framework.config.ts.");
  const registrations = source.statements.filter(ts.isImportDeclaration).filter(statement =>
    ts.isStringLiteral(statement.moduleSpecifier) && referencesModule(config, statement.moduleSpecifier.text, file));
  const registration = registrations[0];
  const bindings = registration?.importClause?.namedBindings;
  if (registrations.length !== 1 || !registration?.importClause || registration.importClause.name || !bindings || !ts.isNamedImports(bindings)
    || bindings.elements.length !== 1 || bindings.elements[0]!.name.text !== choice.text) {
    throw new EditError(422, "Remove the database selection and its shared import in framework.config.ts.");
  }
  const usesBinding = (node: ts.Node): boolean => node !== registration && node !== property.property
    && (ts.isIdentifier(node) && node.text === choice.text || ts.forEachChild(node, usesBinding) === true);
  if (usesBinding(source)) throw new EditError(422, "Remove the other database references in framework.config.ts first.");

  const foreignImport = Object.keys(readSourceManifest(root).files).find(relative => {
    const other = path.join(root, relative);
    if (other === file || other === config || !/\.[cm]?[jt]sx?$/.test(relative)) return false;
    const hasImport = (node: ts.Node): boolean => ts.isStringLiteralLike(node) && referencesModule(other, node.text, file)
      || ts.forEachChild(node, hasImport) === true;
    return hasImport(files.get(other));
  });
  if (foreignImport) throw new EditError(422, `Remove the database reference in ${foreignImport} first.`);

  const declarations = database.source.statements.filter(statement => !ts.isImportDeclaration(statement) && !ts.isEmptyStatement(statement));
  if (declarations.length !== 1 || !ts.isVariableStatement(declarations[0]!) || declarations[0]!.declarationList.declarations.length !== 1) {
    throw new EditError(422, "Remove the database declaration in its shared source module to preserve other code.");
  }
  const kept = removeWithComments(files.text(file), database.source, database.source, [{ from: 0, to: files.text(file).length }]);
  const removedRegistration = removeProperty(before, source, object, property.property!);
  const next = objectCall(config, removedRegistration, "defineFrameworkConfig").source;
  const unusedImport = next.statements.filter(ts.isImportDeclaration).find(statement => ts.isStringLiteral(statement.moduleSpecifier) && referencesModule(config, statement.moduleSpecifier.text, file))!;
  const changes: { file: string; before: string; after: string | null }[] = [
    { file: config, before, after: removeStatement(removedRegistration, unusedImport, next) },
    { file, before: files.text(file), after: kept.trim() ? kept : null },
  ];
  for (const [relative, parseMetadata] of [[DESCRIPTION_FILE, parseDescriptions], [DISPLAY_NAMES_FILE, parseDisplayNames]] as const) {
    if (!existsSync(path.join(root, relative))) continue;
    const file = assertWritable(root, relative);
    const before = files.text(file);
    const metadata = parseMetadata(before);
    const selected = metadata.properties.get(entity);
    if (selected) changes.push({ file, before, after: removeProperty(before, metadata.source, metadata.object, selected) });
  }
  return changes;
}
