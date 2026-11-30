import ts from "typescript";
import type { Editability } from "../../shared/model";
import { hasComments, propertyAt, unwrap } from "./syntax";

export function cognitoReference(object: ts.ObjectLiteralExpression, field: string) {
  const position = propertyAt(object, ["authorizer", field]);
  const expression = position.property?.initializer;
  let value = expression && unwrap(expression);
  let members = 0;
  while (value && (ts.isPropertyAccessExpression(value) || ts.isElementAccessExpression(value))) {
    if (value.questionDotToken || ts.isElementAccessExpression(value) && !ts.isStringLiteralLike(value.argumentExpression)) return undefined;
    value = unwrap(value.expression);
    members++;
  }
  return position.editability.kind !== "spread" && expression && value && members && ts.isIdentifier(value) && !hasComments(expression.getText()) ? unwrap(expression) : undefined;
}

export function webSocketAuthorizerEditability(object: ts.ObjectLiteralExpression): Editability {
  const position = propertyAt(object, ["authorizer"]);
  if (position.editability.kind === "absent" || position.editability.kind === "spread") return position.editability;
  const value = position.property?.initializer;
  return value && ts.isObjectLiteralExpression(unwrap(value)) ? { kind: "literal", text: "{ … }" }
    : { kind: "unsupported", reason: "Edit the computed WebSocket authorizer in source." };
}
