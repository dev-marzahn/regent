const FIELDS_HOLDING_BLOCKS = ["content", "source"];

function withoutMarkers(value) {
  if (Array.isArray(value)) return value.map(withoutMarkers);
  if (typeof value !== "object" || value === null) return value;
  const { cache_control: _marker, ...unmarked } = value;
  for (const field of FIELDS_HOLDING_BLOCKS) {
    if (field in unmarked) unmarked[field] = withoutMarkers(unmarked[field]);
  }
  return unmarked;
}

export function removeClientCacheMarkers(body) {
  delete body.cache_control;
  for (const part of ["system", "tools", "messages"]) {
    if (part in body) body[part] = withoutMarkers(body[part]);
  }
}
