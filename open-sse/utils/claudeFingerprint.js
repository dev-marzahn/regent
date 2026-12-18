import { createHash } from "crypto";
import { CLAUDE_CODE_ENTRYPOINT } from "../providers/shared.js";
import { getClaudeCliVersion } from "./claudeCliVersion.js";

const BILLING_PREFIX = "x-anthropic-billing-header:";
const FINGERPRINT_SALT = "59cf53e54c78";
const FINGERPRINT_POSITIONS = [4, 7, 20];
const CCH_SEED = 0x4d659218e32a3268n;
const CCH_LENGTH = 5;
const CCH_PLACEHOLDER = "00000";
const CCH_PATTERN = /\bcch=[0-9a-f]{5};/;

const MASK64 = (1n << 64n) - 1n;
const PRIME64_1 = 0x9e3779b185ebca87n;
const PRIME64_2 = 0xc2b2ae3d27d4eb4fn;
const PRIME64_3 = 0x165667b19e3779f9n;
const PRIME64_4 = 0x85ebca77c2b2ae63n;
const PRIME64_5 = 0x27d4eb2f165667c5n;

function rotl64(value, bits) {
  return ((value << bits) | (value >> (64n - bits))) & MASK64;
}

function round64(accumulator, input) {
  return (rotl64((accumulator + input * PRIME64_2) & MASK64, 31n) * PRIME64_1) & MASK64;
}

function mergeRound64(accumulator, value) {
  return ((accumulator ^ round64(0n, value)) * PRIME64_1 + PRIME64_4) & MASK64;
}

export function xxHash64(buffer, seed = 0n) {
  const length = buffer.length;
  let offset = 0;
  let hash;

  if (length >= 32) {
    let v1 = (seed + PRIME64_1 + PRIME64_2) & MASK64;
    let v2 = (seed + PRIME64_2) & MASK64;
    let v3 = seed & MASK64;
    let v4 = (seed - PRIME64_1) & MASK64;
    const limit = length - 32;

    while (offset <= limit) {
      v1 = round64(v1, buffer.readBigUInt64LE(offset));
      offset += 8;
      v2 = round64(v2, buffer.readBigUInt64LE(offset));
      offset += 8;
      v3 = round64(v3, buffer.readBigUInt64LE(offset));
      offset += 8;
      v4 = round64(v4, buffer.readBigUInt64LE(offset));
      offset += 8;
    }

    hash = (rotl64(v1, 1n) + rotl64(v2, 7n) + rotl64(v3, 12n) + rotl64(v4, 18n)) & MASK64;
    hash = mergeRound64(hash, v1);
    hash = mergeRound64(hash, v2);
    hash = mergeRound64(hash, v3);
    hash = mergeRound64(hash, v4);
  } else {
    hash = (seed + PRIME64_5) & MASK64;
  }

  hash = (hash + BigInt(length)) & MASK64;

  while (offset + 8 <= length) {
    hash ^= round64(0n, buffer.readBigUInt64LE(offset));
    hash = (rotl64(hash, 27n) * PRIME64_1 + PRIME64_4) & MASK64;
    offset += 8;
  }

  if (offset + 4 <= length) {
    hash ^= (BigInt(buffer.readUInt32LE(offset)) * PRIME64_1) & MASK64;
    hash = (rotl64(hash, 23n) * PRIME64_2 + PRIME64_3) & MASK64;
    offset += 4;
  }

  while (offset < length) {
    hash ^= (BigInt(buffer[offset]) * PRIME64_5) & MASK64;
    hash = (rotl64(hash, 11n) * PRIME64_1) & MASK64;
    offset += 1;
  }

  hash ^= hash >> 33n;
  hash = (hash * PRIME64_2) & MASK64;
  hash ^= hash >> 29n;
  hash = (hash * PRIME64_3) & MASK64;
  hash ^= hash >> 32n;
  return hash & MASK64;
}

export function isBillingText(text) {
  return typeof text === "string" && text.startsWith(BILLING_PREFIX);
}

export function findBillingText(body) {
  if (!body || typeof body !== "object") return null;
  if (Array.isArray(body.system)) {
    const block = body.system.find((item) => isBillingText(item?.text));
    if (block) return block.text;
  }
  if (isBillingText(body.system)) return body.system;
  if (isBillingText(body["x-anthropic-billing-header"])) return body["x-anthropic-billing-header"];
  return null;
}

function setBillingText(body, text) {
  if (Array.isArray(body.system)) {
    const index = body.system.findIndex((item) => isBillingText(item?.text));
    if (index >= 0) {
      const system = [...body.system];
      system[index] = { ...system[index], text };
      body.system = system;
      return;
    }
  }
  if (isBillingText(body.system)) {
    body.system = text;
    return;
  }
  if (isBillingText(body["x-anthropic-billing-header"])) {
    body["x-anthropic-billing-header"] = text;
  }
}

export function extractFirstUserMessageText(body) {
  const messages = Array.isArray(body?.messages) ? body.messages : [];
  for (const message of messages) {
    if (message?.role !== "user") continue;
    if (typeof message.content === "string") return message.content;
    if (!Array.isArray(message.content)) continue;
    let fallback = "";
    for (const block of message.content) {
      if (block?.type !== "text" || typeof block.text !== "string") continue;
      const text = block.text;
      if (!fallback) fallback = text;
      if (!/^<system-reminder>/i.test(text.trim())) return text;
    }
    if (fallback) return fallback;
  }
  return "";
}

export function computeBuildHash(messageText, version) {
  const sampled = FINGERPRINT_POSITIONS.map((index) =>
    index < messageText.length ? messageText.charCodeAt(index) : 0x30,
  );
  const input = FINGERPRINT_SALT + String.fromCharCode(...sampled) + version;
  return createHash("sha256").update(input, "utf8").digest("hex").slice(0, 3);
}

export function computeCch(bodyString) {
  const view = bodyString
    .replace(/"model":"[^"]*"/g, '"model":""')
    .replace(/"max_tokens":\d+,|,?"max_tokens":\d+/g, "");
  const hash = xxHash64(Buffer.from(view, "utf8"), CCH_SEED);
  return (hash & 0xfffffn).toString(16).padStart(CCH_LENGTH, "0");
}

export function isOfficialAnthropicBase(baseUrl) {
  const raw = String(baseUrl || "").trim();
  if (!raw) return true;
  try {
    const url = new URL(raw);
    return (
      url.protocol === "https:" &&
      url.hostname === "api.anthropic.com" &&
      (url.port === "" || url.port === "443")
    );
  } catch {
    return false;
  }
}

export function generateBillingHeader(
  payload,
  { entrypoint = CLAUDE_CODE_ENTRYPOINT, version } = {},
) {
  const cliVersion = version || getClaudeCliVersion();
  const buildHash = computeBuildHash(extractFirstUserMessageText(payload), cliVersion);
  return `${BILLING_PREFIX} cc_version=${cliVersion}.${buildHash}; cc_entrypoint=${entrypoint}; cch=${CCH_PLACEHOLDER};`;
}

export function ensureBillingHeader(body, options = {}) {
  if (!body || typeof body !== "object" || findBillingText(body)) return body;
  const billing = { type: "text", text: generateBillingHeader(body, options) };
  if (Array.isArray(body.system)) return { ...body, system: [billing, ...body.system] };
  if (typeof body.system === "string") {
    return { ...body, system: [billing, { type: "text", text: body.system }] };
  }
  return { ...body, system: [billing] };
}

export function stripBillingHeader(body) {
  if (!body || typeof body !== "object") return body;
  let changed = false;
  const result = { ...body };
  if (Array.isArray(result.system)) {
    const kept = result.system.filter((block) => !isBillingText(block?.text));
    if (kept.length !== result.system.length) {
      changed = true;
      if (kept.length) result.system = kept;
      else delete result.system;
    }
  } else if (isBillingText(result.system)) {
    delete result.system;
    changed = true;
  }
  if (isBillingText(result["x-anthropic-billing-header"])) {
    delete result["x-anthropic-billing-header"];
    changed = true;
  }
  return changed ? result : body;
}

export function signClaudeBody(body) {
  const billing = findBillingText(body);
  if (!billing) return body;

  const placeholder = billing.replace(CCH_PATTERN, `cch=${CCH_PLACEHOLDER};`);
  let withPlaceholder = placeholder;
  if (!withPlaceholder.includes(`cch=${CCH_PLACEHOLDER};`)) {
    const entrypoint = withPlaceholder.match(/cc_entrypoint=[^;]+;/);
    if (!entrypoint) return body;
    withPlaceholder = withPlaceholder.replace(
      entrypoint[0],
      `${entrypoint[0]} cch=${CCH_PLACEHOLDER};`,
    );
  }

  const result = { ...body };
  setBillingText(result, withPlaceholder);
  const cch = computeCch(JSON.stringify(result));
  setBillingText(result, withPlaceholder.replace(`cch=${CCH_PLACEHOLDER};`, `cch=${cch};`));
  return result;
}
