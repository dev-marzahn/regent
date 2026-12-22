// Pure text helpers for editing Hermes `config.yaml` / `.env` in place.
// Kept out of route.js so they are unit-testable (tests/unit/hermes-yaml.test.js).
//
// Hermes YAML shapes (see https://hermes-agent.nousresearch.com/docs/user-guide/configuration):
//   model:                      # top-level mapping block (children indented)
//     provider: "custom"
//     default: "provider/model"
//   model: ""                   # fresh install ships this scalar sentinel ("not configured")
//   delegation: { ... }         # top-level, subagent model
//   auxiliary: { <task>: { provider, model, base_url, api_key } }

import { yamlString, assertConfigValue, ConfigValueError } from "../configText.js";
import { parseYaml, prependYamlKey, removeYamlKey, setYamlFields } from "./yamlBlocks.js";

const ROLE_RE = /^[A-Za-z0-9_-]{1,64}$/;
export const assertRoleName = (role) => {
  if (!ROLE_RE.test(String(role))) throw new ConfigValueError("Role", "Invalid Hermes role name");
  return role;
};

export const API_KEY_REF = "${OPENAI_API_KEY}";

const endpointFields = (baseUrl) => ({
  base_url: yamlString(baseUrl, "Base URL"),
  api_key: API_KEY_REF,
});

const customFields = (modelField, model, baseUrl) => ({
  [modelField]: yamlString(model, "Model"),
  provider: '"custom"',
  ...endpointFields(baseUrl),
});

const upsertCustomBlock = (yaml, path, fields, conflictingFields) =>
  conflictingFields.reduce(
    (text, field) => removeYamlKey(text, [...path, field]),
    setYamlFields(yaml, path, fields),
  );

export const upsertModelBlock = (yaml, model, baseUrl) => {
  const opened = Object.hasOwn(parseYaml(yaml), "model") ? yaml : prependYamlKey(yaml, "model");
  const fields = customFields("default", model, baseUrl);
  return upsertCustomBlock(opened, ["model"], fields, ["model", "api_mode"]);
};

const upsertRoleBlock = (yaml, path, model, baseUrl) =>
  upsertCustomBlock(yaml, path, customFields("model", model, baseUrl), ["default", "api_mode"]);

export const upsertDelegationBlock = (yaml, model, baseUrl) =>
  upsertRoleBlock(yaml, ["delegation"], model, baseUrl);

export const upsertAuxRole = (yaml, role, model, baseUrl) =>
  upsertRoleBlock(yaml, ["auxiliary", assertRoleName(role)], model, baseUrl);

const mappingOrNull = (value) => (typeof value === "object" ? value : null);

export const parseHermesConfig = (yaml) => {
  const { model, delegation, auxiliary, stt } = parseYaml(yaml);
  return {
    model: mappingOrNull(model),
    delegation: mappingOrNull(delegation),
    auxiliary: mappingOrNull(auxiliary) ?? {},
    stt: mappingOrNull(stt),
  };
};

// .env helpers — upsert/remove single KEY=VALUE line
export const upsertEnvVar = (envText, key, value) => {
  const re = new RegExp(`^${key}=.*$`, "m");
  // .env values are read raw up to the line end, so a line break is the only escape hatch.
  const line = `${key}=${assertConfigValue(value, key)}`;
  if (re.test(envText)) return envText.replace(re, () => line);
  return envText.length > 0 && !envText.endsWith("\n") ? `${envText}\n${line}\n` : `${envText}${line}\n`;
};

export const removeEnvVar = (envText, key) => {
  const re = new RegExp(`^${key}=.*\\r?\\n?`, "m");
  return envText.replace(re, "");
};

export const readEnvVar = (envText, key) =>
  envText.match(new RegExp(`^${key}=["']?([^"'\\s]*)`, "m"))?.[1];

export const isCustomBlock = (cfg) => cfg?.provider === "custom";

// ── stt: audio transcription via 9router ─────────────────────────────────────────────
// Hermes runs voice messages / audio attachments through `stt.provider`; the "openai"
// backend is OpenAI-SDK-shaped and honours stt.openai.base_url + stt.openai.api_key as
// endpoint overrides (tools/transcription_cloud.py `_direct_openai_credentials`), and
// load_config() expands the ${OPENAI_API_KEY} reference from the profile's .env. Pointing
// it at 9router's /v1/audio/transcriptions routes every transcription through the proxy:
//
//   stt:
//     enabled: true
//     provider: "openai"
//     openai:
//       model: "groq/whisper-large-v3"   # provider-qualified — 9router routes on it
//       base_url: "http://127.0.0.1:20128/v1"
//       api_key: ${OPENAI_API_KEY}
export const upsertSttRegent = (yaml, model, baseUrl) =>
  setYamlFields(
    setYamlFields(yaml, ["stt"], { enabled: "true", provider: '"openai"' }),
    ["stt", "openai"],
    { model: yamlString(model, "Model"), ...endpointFields(baseUrl) },
  );
