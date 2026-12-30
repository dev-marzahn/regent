const PATH_ADDED_TO_EACH_REQUEST = {
  "anthropic-compatible": "/messages",
  "custom-embedding": "/embeddings",
};

export function nodeBaseUrl(type, baseUrl) {
  const trimmed = baseUrl.trim();
  const path = PATH_ADDED_TO_EACH_REQUEST[type];
  if (!path) return trimmed;
  const base = trimmed.replace(/\/$/, "");
  return base.endsWith(path) ? base.slice(0, -path.length) : base;
}
