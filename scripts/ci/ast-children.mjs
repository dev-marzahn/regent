const METADATA_KEYS = new Set(["loc", "leadingComments", "trailingComments"]);
const WRAPPER_TYPES = new Set([
  "TSAsExpression",
  "TSSatisfiesExpression",
  "TSTypeAssertion",
  "TSNonNullExpression",
  "ParenthesizedExpression",
]);

export function childNodes(node) {
  return Object.entries(node)
    .filter(([key]) => !METADATA_KEYS.has(key))
    .flatMap(([, value]) => value)
    .filter((value) => typeof value?.type === "string");
}

export function unwrapExpr(node) {
  let cur = node;
  while (cur && WRAPPER_TYPES.has(cur.type)) cur = cur.expression;
  return cur;
}

export function propKeyName(node) {
  if (node.computed) return null;
  if (node.key.type === "Identifier") return node.key.name;
  if (node.key.type === "StringLiteral") return node.key.value;
  if (node.key.type === "NumericLiteral") return String(node.key.value);
  return null;
}
