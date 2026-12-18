import { isObject } from "./geminiValues.js";

const schemaMaps = ["properties", "defs", "$defs"];
const schemaLists = ["anyOf", "oneOf", "allOf", "prefixItems"];

export function validGeminiSchema(schema, depth = 0) {
  if (!isObject(schema) || depth > 64) return false;
  if (schema.type !== undefined && (typeof schema.type !== "string" || !schema.type.trim()))
    return false;
  const validChild = (child) => validGeminiSchema(child, depth + 1);
  for (const key of schemaMaps) {
    if (
      schema[key] !== undefined &&
      (!isObject(schema[key]) || !Object.values(schema[key]).every(validChild))
    )
      return false;
  }
  for (const key of schemaLists) {
    if (
      schema[key] !== undefined &&
      (!Array.isArray(schema[key]) || !schema[key].every(validChild))
    )
      return false;
  }
  return (
    (schema.items === undefined || validChild(schema.items)) &&
    (schema.additionalProperties === undefined ||
      typeof schema.additionalProperties === "boolean" ||
      validChild(schema.additionalProperties))
  );
}

function normalizeSchema(schema) {
  if (!isObject(schema)) return schema;
  const result = { ...schema };
  if (typeof schema.type === "string") result.type = schema.type.toLowerCase();
  for (const key of schemaMaps) {
    if (schema[key])
      result[key] = Object.fromEntries(
        Object.entries(schema[key]).map(([name, child]) => [name, normalizeSchema(child)]),
      );
  }
  for (const key of ["items", "additionalProperties"]) {
    if (isObject(schema[key])) result[key] = normalizeSchema(schema[key]);
  }
  for (const key of schemaLists) {
    if (Array.isArray(schema[key])) result[key] = schema[key].map(normalizeSchema);
  }
  return result;
}

export function geminiParameters({ parameters, parametersJsonSchema }) {
  return (
    parametersJsonSchema ??
    (parameters ? normalizeSchema(parameters) : { type: "object", properties: {} })
  );
}

export function geminiCallIds(contents) {
  const reserved = new Set();
  const explicitResults = new Set();
  for (const content of contents) {
    for (const part of content.parts ?? []) {
      const id = part.functionCall?.id ?? part.functionResponse?.id;
      if (id) reserved.add(id);
      if (part.functionResponse?.id) explicitResults.add(part.functionResponse.id);
    }
  }
  let sequence = 0;
  function allocate(name) {
    let id = `call_${name}`;
    while (reserved.has(id)) id = `call_${++sequence}`;
    reserved.add(id);
    return id;
  }

  const pending = new Map();
  return {
    call({ name, id }) {
      if (explicitResults.has(id)) return id;
      const callId = id || allocate(name);
      if (!pending.has(name)) pending.set(name, new Set());
      pending.get(name).add(callId);
      return callId;
    },
    response({ name, id }) {
      const calls = pending.get(name);
      const match = id || calls?.values().next().value || `call_${name}`;
      calls?.delete(match);
      return match;
    },
  };
}
