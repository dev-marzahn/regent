import { DISPLAY_NAME, PROVIDER_KEY, PROVIDER_KEYS, LEGACY_PROVIDER_KEY } from "@/shared/constants/brand.js";
import { tomlString } from "@/app/api/cli-tools/configText.js";
import {
  STRING_LITERAL,
  findTable,
  readTomlString,
  removeTable,
  removeTableTree,
  replaceTableBody,
  withFinalNewline,
} from "./tomlTables.js";

export const GROK_MAIN_MODEL_SLOT = PROVIDER_KEY;
const LEGACY_MAIN_MODEL_SLOT = LEGACY_PROVIDER_KEY;
export const GROK_SUBAGENT_TYPES = ["general-purpose", "explore", "plan"];
const OWN_SLOTS = PROVIDER_KEYS.flatMap((key) => [key, ...GROK_SUBAGENT_TYPES.map((type) => `${key}-${type}`)]);

const UNSET_SENTINELS = PROVIDER_KEYS.map((key) => `__${key}_unset__`);
const MODELS_SECTION = ["models"];
const SUBAGENT_MODELS_SECTION = ["subagents", "models"];
const modelSection = (slot) => ["model", slot];

const escapeRegExp = (value) => value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

const stringFieldRegExp = (key) =>
  new RegExp(`^([ \\t]*${escapeRegExp(key)}[ \\t]*=[ \\t]*)(${STRING_LITERAL})`, "m");
const markerRegExp = ({ marker }) =>
  new RegExp(`^# (?:${PROVIDER_KEYS.join("|")})-${marker} = (${STRING_LITERAL})[ \\t]*\\r?\\n?`, "gm");

const modelSlot = (type) => `${GROK_MAIN_MODEL_SLOT}-${type}`;

const DEFAULT_MODEL = { section: MODELS_SECTION, key: "default", marker: "prev-default" };
const subagentModel = (type) => ({
  section: SUBAGENT_MODELS_SECTION,
  key: type,
  marker: `prev-subagent-${type}`,
});

function getSectionField(toml, section, key) {
  const field = findTable(toml, section)?.body.match(stringFieldRegExp(key));
  return field ? readTomlString(field[2]) : null;
}

function getSectionNumber(toml, section, key) {
  const field = findTable(toml, section)?.body.match(
    new RegExp(`^[ \\t]*${escapeRegExp(key)}[ \\t]*=[ \\t]*([0-9]+(?:\\.[0-9]+)?)`, "m"),
  );
  if (!field) return null;
  const value = Number(field[1]);
  return Number.isFinite(value) ? value : null;
}

function setSectionField(toml, section, key, value) {
  const literal = tomlString(value);
  const line = `${key} = ${literal}\n`;
  const table = findTable(toml, section);
  if (!table) return `${toml}\n[${section.join(".")}]\n${line}`;

  const field = stringFieldRegExp(key);
  const nextBody = field.test(table.body)
    ? table.body.replace(field, (_field, assignment) => `${assignment}${literal}`)
    : `${line}${table.body}`;
  return replaceTableBody(toml, table, nextBody);
}

function deleteSectionField(toml, section, key) {
  const table = findTable(toml, section);
  const field = new RegExp(`^[ \\t]*${escapeRegExp(key)}[ \\t]*=[^\\r\\n]*\\r?\\n?`, "m");
  const nextBody = table.body.replace(field, "");
  return nextBody ? replaceTableBody(toml, table, nextBody) : removeTable(toml, table);
}

function parseModelSection(toml, slot) {
  const section = modelSection(slot);
  const table = findTable(toml, section);
  if (!table) return null;
  const contextWindow = getSectionNumber(toml, section, "context_window");
  return {
    model: getSectionField(toml, section, "model"),
    base_url: getSectionField(toml, section, "base_url"),
    name: getSectionField(toml, section, "name"),
    api_key: getSectionField(toml, section, "api_key"),
    api_backend: getSectionField(toml, section, "api_backend"),
    context_window: Number.isFinite(contextWindow) && contextWindow > 0 ? contextWindow : null,
    raw: table.body,
  };
}

function buildModelSection({ slot, model, baseUrl, apiKey, contextWindow, name }) {
  const lines = [
    `[model.${slot}]`,
    `model = ${tomlString(model)}`,
    `base_url = ${tomlString(baseUrl)}`,
    `name = ${tomlString(name)}`,
    `description = ${tomlString(`Routed via ${DISPLAY_NAME} gateway`)}`,
    `api_backend = "chat_completions"`,
  ];
  if (apiKey) lines.push(`api_key = ${tomlString(apiKey)}`);
  if (Number.isFinite(contextWindow) && contextWindow > 0) {
    lines.push(`context_window = ${Math.floor(contextWindow)}`);
  }
  return `${lines.join("\n")}\n`;
}

function upsertModelSection(toml, config) {
  const table = findTable(toml, modelSection(config.slot));
  const section = buildModelSection(config);
  return table
    ? toml.slice(0, table.start) + section + toml.slice(table.end)
    : `${toml}\n${section}`;
}

const removeModelSection = (toml, slot) => removeTableTree(toml, modelSection(slot));

function insertMarker(toml, marker) {
  const position = findTable(toml, modelSection(GROK_MAIN_MODEL_SLOT))?.start ?? toml.length;
  return toml.slice(0, position) + marker + toml.slice(position);
}

function rememberPrevious(toml, setting) {
  const current = getSectionField(toml, setting.section, setting.key);
  if (OWN_SLOTS.includes(current)) return toml;
  const next = toml.replace(markerRegExp(setting), "");
  if (current === null) return next;
  return insertMarker(next, `# ${PROVIDER_KEY}-${setting.marker} = ${tomlString(current)}\n`);
}

function restorePrevious(toml, setting) {
  const { section, key } = setting;
  const marker = markerRegExp(setting).exec(toml);
  const previous = marker && readTomlString(marker[1]);
  const next = toml.replace(markerRegExp(setting), "");
  if (!OWN_SLOTS.includes(getSectionField(next, section, key))) return next;
  return previous === null || UNSET_SENTINELS.includes(previous)
    ? deleteSectionField(next, section, key)
    : setSectionField(next, section, key, previous);
}

/**
 * Rename everything a pre-rebrand install wrote under the legacy `9router` slot names
 * (`[model.9router]`, `[model.9router-<type>]`, `default = "9router"`, subagent mappings,
 * `# 9router-prev-*` markers) to the current `regent` names, so parse/apply/reset only
 * deal with one set of names. When a current-named section already exists the legacy
 * duplicate is dropped instead. No-op for configs without legacy names.
 */
export function migrateLegacyGrokBuildConfig(toml) {
  if (!toml || !toml.includes(LEGACY_MAIN_MODEL_SLOT)) return toml;
  let next = toml;
  const slots = [
    [LEGACY_MAIN_MODEL_SLOT, GROK_MAIN_MODEL_SLOT],
    ...GROK_SUBAGENT_TYPES.map((type) => [`${LEGACY_MAIN_MODEL_SLOT}-${type}`, modelSlot(type)]),
  ];
  for (const [legacy, current] of slots) {
    const table = findTable(next, modelSection(legacy));
    if (!table) continue;
    next = findTable(next, modelSection(current))
      ? removeModelSection(next, legacy)
      : `${next.slice(0, table.start)}[model.${current}]${next.slice(table.headerEnd)}`;
  }
  if (getSectionField(next, MODELS_SECTION, "default") === LEGACY_MAIN_MODEL_SLOT) {
    next = setSectionField(next, MODELS_SECTION, "default", GROK_MAIN_MODEL_SLOT);
  }
  for (const type of GROK_SUBAGENT_TYPES) {
    if (getSectionField(next, SUBAGENT_MODELS_SECTION, type) === `${LEGACY_MAIN_MODEL_SLOT}-${type}`) {
      next = setSectionField(next, SUBAGENT_MODELS_SECTION, type, modelSlot(type));
    }
  }
  const legacyMarker = new RegExp(`^# ${escapeRegExp(LEGACY_MAIN_MODEL_SLOT)}-prev-`, "gm");
  return next.replace(legacyMarker, `# ${GROK_MAIN_MODEL_SLOT}-prev-`);
}

export function parseGrokBuildConfig(rawToml) {
  const toml = migrateLegacyGrokBuildConfig(rawToml);
  const subagentModels = {};
  const subagentMappings = {};
  for (const type of GROK_SUBAGENT_TYPES) {
    const mapping = getSectionField(toml, SUBAGENT_MODELS_SECTION, type);
    subagentMappings[type] = mapping;
    subagentModels[type] = mapping === modelSlot(type)
      ? parseModelSection(toml, mapping)
      : null;
  }

  return {
    model: parseModelSection(toml, GROK_MAIN_MODEL_SLOT),
    default: getSectionField(toml, MODELS_SECTION, "default"),
    subagentModels,
    subagentMappings,
  };
}

/**
 * Apply main model and optional per-type subagent overrides while preserving all unrelated TOML.
 * `subagentModels === undefined` leaves existing subagent config untouched for API compatibility.
 */
export function applyGrokBuildConfig(
  toml,
  { baseUrl, apiKey, model, contextWindow, subagentModels },
) {
  let next = rememberPrevious(migrateLegacyGrokBuildConfig(withFinalNewline(toml)), DEFAULT_MODEL);
  next = upsertModelSection(next, {
    slot: GROK_MAIN_MODEL_SLOT,
    model,
    baseUrl,
    apiKey,
    contextWindow,
    name: DISPLAY_NAME,
  });
  next = setSectionField(next, MODELS_SECTION, "default", GROK_MAIN_MODEL_SLOT);

  if (subagentModels && typeof subagentModels === "object") {
    for (const type of GROK_SUBAGENT_TYPES) {
      const selected = subagentModels[type];
      const slot = modelSlot(type);
      if (selected?.model) {
        next = rememberPrevious(next, subagentModel(type));
        next = upsertModelSection(next, {
          slot,
          model: selected.model,
          baseUrl,
          apiKey,
          contextWindow: selected.contextWindow,
          name: `${DISPLAY_NAME} ${type}`,
        });
        next = setSectionField(next, SUBAGENT_MODELS_SECTION, type, slot);
      } else {
        next = restorePrevious(next, subagentModel(type));
        next = removeModelSection(next, slot);
      }
    }
  }

  return next;
}

export function resetGrokBuildConfig(toml) {
  const settings = [DEFAULT_MODEL, ...GROK_SUBAGENT_TYPES.map(subagentModel)];
  const restored = settings.reduce(restorePrevious, toml);
  return OWN_SLOTS.reduce(removeModelSection, restored);
}

export function getGrokSubagentSlot(type) {
  return GROK_SUBAGENT_TYPES.includes(type) ? modelSlot(type) : null;
}
