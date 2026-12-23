const METADATA_KEYS = new Set(["loc", "leadingComments", "trailingComments"]);

export function childNodes(node) {
  return Object.entries(node)
    .filter(([key]) => !METADATA_KEYS.has(key))
    .flatMap(([, value]) => value)
    .filter((value) => typeof value?.type === "string");
}
