export function isObject(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

export function nonempty(value) {
  return typeof value === "string" && value.trim().length > 0;
}
