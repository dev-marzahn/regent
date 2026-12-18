const UNICODE_PROPERTY_ESCAPE = /(^|[^\\])(\\\\)*\\[pP]\{/;
const SCHEMA_MAPS = new Set(["properties", "patternProperties", "$defs", "definitions", "dependentSchemas", "dependencies"]);
const SUBSCHEMAS = new Set([
  "items", "additionalItems", "prefixItems", "contains", "unevaluatedItems", "additionalProperties",
  "unevaluatedProperties", "propertyNames", "allOf", "anyOf", "oneOf", "not", "if", "then", "else", "contentSchema",
]);

export function hasUnicodePropertyEscape(pattern) {
  return typeof pattern === "string" && UNICODE_PROPERTY_ESCAPE.test(pattern);
}

function hasLookaround(pattern) {
  if (typeof pattern !== "string") return false;
  let inCharacterClass = false;
  for (let i = 0; i < pattern.length; i++) {
    const char = pattern[i];
    if (char === "\\") i++;
    else if (inCharacterClass) {
      if (char === "]") inCharacterClass = false;
    } else if (char === "[") inCharacterClass = true;
    else if (char === "(" && /^\(\?<?[=!]/.test(pattern.slice(i, i + 4))) return true;
  }
  return false;
}

function stripNode(node, stats, schemaMap = false) {
  if (!node || typeof node !== "object") return node;
  const before = stats.removed;
  if (Array.isArray(node)) {
    const items = node.map(item => stripNode(item, stats));
    return stats.removed === before ? node : items;
  }
  const next = { ...node };
  for (const [key, value] of Object.entries(node)) {
    if (schemaMap) {
      next[key] = stripNode(value, stats);
    } else if (key === "uniqueItems" || (key === "pattern" && (hasUnicodePropertyEscape(value) || hasLookaround(value)))) {
      delete next[key];
      stats.removed++;
    } else if (SCHEMA_MAPS.has(key) || SUBSCHEMAS.has(key)) {
      next[key] = stripNode(value, stats, SCHEMA_MAPS.has(key));
    }
  }
  return stats.removed === before ? node : next;
}

export function stripCodexUnsupportedPatterns(schema, stats = { removed: 0 }) {
  return stripNode(schema, stats);
}
