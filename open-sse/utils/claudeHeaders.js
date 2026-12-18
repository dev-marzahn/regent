export function headerValue(headers, name) {
  if (!headers) return "";
  if (typeof headers.get === "function") return headers.get(name) || "";
  const key = Object.keys(headers).find((candidate) => candidate.toLowerCase() === name);
  return key ? headers[key] : "";
}

export function setHeader(headers, name, value) {
  const key = Object.keys(headers).find((candidate) => candidate.toLowerCase() === name);
  headers[key || name] = value;
}
