const SECRET_FIELD_NAME = /(?:token|secret|key|verifier)$/i;

export const secretFieldsOf = (fields) =>
  Object.entries(fields || {})
    .filter(([name, value]) => SECRET_FIELD_NAME.test(name) && typeof value === "string")
    .map(([, value]) => value);

export function secretsInPastedCode(code) {
  const pasted = String(code ?? "");
  const query = new URLSearchParams(pasted.slice(pasted.indexOf("?") + 1));
  return [pasted, ...pasted.split(/[\s#]+/), ...secretFieldsOf(Object.fromEntries(query))];
}

export const secretsInCookie = (cookie) => [
  cookie,
  ...cookie.split(";").map((pair) => pair.slice(pair.indexOf("=") + 1).trim()),
];
