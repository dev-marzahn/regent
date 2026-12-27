import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  modelKind,
  modelSupportedFormats,
  normalizeModel,
} from "../open-sse/providers/models/schema.js";
import REGISTRY from "../open-sse/providers/registry/index.js";
import { PROVIDER_DEFAULTS } from "../open-sse/providers/schema.js";
import { FORMATS } from "../open-sse/translator/formats.js";
import { PROVIDER_DISPLAY } from "../src/shared/constants/providersDisplay.js";

const CATALOG_FILE = join(
  import.meta.dirname,
  "../kotlin/providers/src/commonMain/resources/provider-catalog.json",
);
const CLAUDE_CODE = "claude";
const CATALOG_FORMATS = [FORMATS.CLAUDE, FORMATS.OPENAI, FORMATS.OPENAI_RESPONSES];
const CATEGORIES_WITH_A_KEY = ["apikey", "freeTier"];
const X_API_KEY = { header: "x-api-key", scheme: "raw" };
const NEEDS_ITS_EXECUTOR = {
  clinepass: "sends headers with the version and platform of the running app",
  "codebuddy-cn": "sends new request and conversation ids in the headers of every request",
  "codebuddy-intl": "sends new request and conversation ids in the headers of every request",
  kimi: "picks the host by the kind of key and sends device headers",
  qoder: "signs requests in its own protocol",
  "qoder-cn": "signs requests in its own protocol",
  "vertex-partner": "builds the URL from a Google Cloud project",
};
const REASONS_TO_LEAVE_OUT = [
  { reason: "hidden", applies: (entry) => entry.hidden },
  { reason: "deprecated", applies: (entry) => entry.display.deprecated },
  { reason: "needs no key", applies: (entry) => entry.noAuth || entry.transport.noAuth },
  { reason: "needs more than a key", applies: (entry) => entry.hasProviderSpecificData },
  {
    reason: "speaks another format",
    applies: (entry) => !CATALOG_FORMATS.includes(formatOf(entry.transport)),
  },
  { reason: "no format that all its chat models take", applies: (entry) => !transportOf(entry) },
];

const formatOf = (transport) => transport.format ?? PROVIDER_DEFAULTS.format;

function chatsWithAKey({ authModes, category, serviceKinds, transport }) {
  const takesKey = authModes?.includes("apikey") ?? CATEGORIES_WITH_A_KEY.includes(category);
  const chats = transport && (serviceKinds?.includes("llm") ?? true);
  return Boolean(takesKey && chats);
}

function reasonToLeaveOut(entry) {
  const found = REASONS_TO_LEAVE_OUT.find(({ applies }) => applies(entry));
  return found?.reason ?? NEEDS_ITS_EXECUTOR[entry.id];
}

const chatModelsOf = (entry) =>
  (entry.models ?? []).map(normalizeModel).filter((model) => modelKind(model) === "llm");

function transportOf(entry) {
  const models = chatModelsOf(entry);
  return [entry.transport, ...(entry.transports ?? [])].find((transport) =>
    models.every((model) => modelSupportedFormats(model)?.includes(formatOf(transport)) ?? true),
  );
}

function catalogModels(entry) {
  const nameBySentId = new Map();
  for (const { id, upstreamModelId = id, name } of chatModelsOf(entry)) {
    if (!nameBySentId.has(upstreamModelId)) nameBySentId.set(upstreamModelId, name);
  }
  return [...nameBySentId].map(([id, name]) => ({ id, name }));
}

function credentialHeader(transport, credentialKind) {
  const auth =
    transport.auth ?? (formatOf(transport) === FORMATS.CLAUDE ? X_API_KEY : PROVIDER_DEFAULTS.auth);
  const { header, scheme } = auth[credentialKind] ?? auth;
  return { name: header, prefix: scheme === "bearer" ? "Bearer " : "" };
}

function catalogEntry(entry) {
  const transport = transportOf(entry);
  return {
    id: entry.id,
    name: entry.display.name,
    format: formatOf(transport),
    url: transport.baseUrl + (transport.urlSuffix ?? ""),
    headers: transport.headers ?? {},
    credential: credentialHeader(transport, entry.id === CLAUDE_CODE ? "oauth" : "apiKey"),
    models: catalogModels(entry),
    takesAnyModelId: entry.passthroughModels === true,
    keyUrl: entry.display.notice?.apiKeyUrl,
    riskNotice: PROVIDER_DISPLAY[entry.id].riskNotice,
  };
}

export function catalogOf(registry) {
  return registry
    .filter(
      (entry) => entry.id === CLAUDE_CODE || (chatsWithAKey(entry) && !reasonToLeaveOut(entry)),
    )
    .map(catalogEntry);
}

export const catalogJson = () => `${JSON.stringify(catalogOf(REGISTRY), null, 2)}\n`;

function main() {
  writeFileSync(CATALOG_FILE, catalogJson());
  console.log(
    `In the catalog: ${catalogOf(REGISTRY)
      .map(({ id }) => id)
      .join(", ")}`,
  );
  console.log("API-key chat providers left out:");
  for (const entry of REGISTRY.filter(chatsWithAKey)) {
    const reason = reasonToLeaveOut(entry);
    if (reason) console.log(`  ${entry.id}: ${reason}`);
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) main();
