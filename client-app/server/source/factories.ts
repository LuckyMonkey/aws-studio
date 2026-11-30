import ts from "typescript";

/** Resolve only official framework imports, including named and namespace aliases. */
export function frameworkExport(source: ts.SourceFile, expression: ts.Expression, module = "aws-studio/config"): string | undefined {
  for (const statement of source.statements) {
    if (!ts.isImportDeclaration(statement) || !ts.isStringLiteral(statement.moduleSpecifier) || statement.moduleSpecifier.text !== module || statement.importClause?.isTypeOnly) continue;
    const bindings = statement.importClause?.namedBindings;
    if (bindings && ts.isNamedImports(bindings) && ts.isIdentifier(expression)) {
      const binding = bindings.elements.find(binding => !binding.isTypeOnly && binding.name.text === expression.text);
      if (binding) return binding.propertyName?.text ?? binding.name.text;
    }
    if (bindings && ts.isNamespaceImport(bindings) && ts.isPropertyAccessExpression(expression) && ts.isIdentifier(expression.expression) && expression.expression.text === bindings.name.text) return expression.name.text;
  }
  return undefined;
}

export function descriptorFactory(source: ts.SourceFile, call: ts.CallExpression): string | undefined {
  const direct = frameworkExport(source, call.expression);
  if (direct === "stack" || direct === "cdk") return direct;
  const access = call.expression;
  return ts.isPropertyAccessExpression(access) && frameworkExport(source, access.expression) === "input" && ["fromEnv", "value", "secret"].includes(access.name.text) ? access.name.text : undefined;
}

/** A direct call to the installed framework's database factory, including import aliases. */
export function applicationDatabaseFactoryCall(source: ts.SourceFile): ts.CallExpression | undefined {
  const module = "aws-studio/cdk/rds-stack";
  if (!source.statements.some(statement => ts.isImportDeclaration(statement) && ts.isStringLiteral(statement.moduleSpecifier) && statement.moduleSpecifier.text === module)) return;
  const visit = (node: ts.Node): ts.CallExpression | undefined => {
    if (ts.isCallExpression(node) && frameworkExport(source, node.expression, module) === "createFrameworkDatabase") return node;
    return ts.forEachChild(node, visit);
  };
  return visit(source);
}
