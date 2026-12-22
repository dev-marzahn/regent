const CLAUDE_COMPACT_HEADER = "x-regent-compact-model";
const RESTORE_KEY = "_regentCompactRestore";
const CUSTOM_HEADERS = "ANTHROPIC_CUSTOM_HEADERS";
const HINT_HEADERS = "CLAUDE_CODE_GATEWAY_HINT_HEADERS";
const PRECOMPUTE = "precomputeCompactionEnabled";

function isCompactHeaderLine(line) {
  const colon = line.indexOf(":");
  return colon >= 0 && line.slice(0, colon).trim().toLowerCase() === CLAUDE_COMPACT_HEADER;
}

function splitCustomHeaders(env) {
  const headers = env?.[CUSTOM_HEADERS];
  const lines = typeof headers === "string" ? headers.split(/\r?\n/) : [];
  const compactLine = lines.findLast(isCompactHeaderLine);
  return {
    model: compactLine ? compactLine.slice(compactLine.indexOf(":") + 1).trim() : "",
    other: lines.filter((line) => !isCompactHeaderLine(line)).join("\n"),
  };
}

function readCompactModel(env) {
  return splitCustomHeaders(env).model;
}

function enableCompactModel(settings, model) {
  const { env } = settings;
  settings[RESTORE_KEY] ??= { hints: env[HINT_HEADERS], precompute: settings[PRECOMPUTE] };
  settings[PRECOMPUTE] = false;
  env[HINT_HEADERS] = "1";
  env[CUSTOM_HEADERS] = [splitCustomHeaders(env).other, `${CLAUDE_COMPACT_HEADER}: ${model}`]
    .filter(Boolean)
    .join("\n");
}

function restoreUnlessChanged(target, key, current, previous, isRestorable) {
  if (target[key] !== current) return;
  if (isRestorable(previous)) target[key] = previous;
  else delete target[key];
}

function disableCompactModel(settings) {
  const { env } = settings;
  const { model, other } = splitCustomHeaders(env);
  const previous = settings[RESTORE_KEY];
  if (!model && !previous) return;
  if (other) env[CUSTOM_HEADERS] = other;
  else delete env[CUSTOM_HEADERS];
  if (!previous) return;
  restoreUnlessChanged(env, HINT_HEADERS, "1", previous.hints, (value) => typeof value === "string");
  restoreUnlessChanged(settings, PRECOMPUTE, false, previous.precompute, (value) => typeof value === "boolean");
  delete settings[RESTORE_KEY];
}

function setCompactModel(settings, model) {
  if (model) enableCompactModel(settings, model);
  else disableCompactModel(settings);
}

module.exports = { readCompactModel, setCompactModel };
