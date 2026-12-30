import { createHash } from "node:crypto";
import { thinkingSignature } from "../utils/claudeSignature.js";

const TTL_MS = 1000 * 60 * 60;
const MAX_ENTRIES = 1000;
export const MAX_ENTRY_CHARS = 2 * 1024 * 1024;
const MAX_TOTAL_CHARS = 64 * 1024 * 1024;

const SEEN_TTL_MS = 1000 * 60 * 60 * 12;
const MAX_SEEN = 50_000;

const NO_API_KEY = "none";
const SEPARATOR = "\u0000";

const entries = new Map();
const seenSignatures = new Map();
let totalChars = 0;

function normalizeModel(model) {
  if (typeof model !== "string") return "";
  const leaf = model.trim().toLowerCase().split("/").pop();
  return leaf.replace(/\s*(\([^()]*\)|\[[^[\]]*\])\s*$/, "").replace(/-\d{8}$/, "");
}

function bindingKey({ provider, model, connectionId, apiKeyId }) {
  const normalizedModel = normalizeModel(model);
  if (!provider || !normalizedModel || !connectionId) return null;
  return [provider, normalizedModel, connectionId, apiKeyId || NO_API_KEY].join(SEPARATOR);
}

const entryKey = (binding, toolUseId) => `${binding}${SEPARATOR}${toolUseId}`;

function blockSize(block) {
  return block.type === "thinking"
    ? (block.thinking?.length || 0) + block.signature.length
    : block.data.length;
}

function deleteKey(key) {
  const entry = entries.get(key);
  if (!entry) return;
  entries.delete(key);
  totalChars -= entry.size;
}

function prune(now) {
  for (const [key, entry] of entries) {
    if (entry.expiresAt <= now) deleteKey(key);
  }
  while (entries.size > MAX_ENTRIES || totalChars > MAX_TOTAL_CHARS) {
    const oldest = entries.keys().next().value;
    if (oldest === undefined) break;
    deleteKey(oldest);
  }
}

function replayableBlock(block) {
  if (block?.type === "thinking" && typeof block.signature === "string" && block.signature) {
    return { type: "thinking", thinking: typeof block.thinking === "string" ? block.thinking : "", signature: block.signature };
  }
  if (block?.type === "redacted_thinking" && typeof block.data === "string" && block.data) {
    return { type: "redacted_thinking", data: block.data };
  }
  return null;
}

function collectSegments(content) {
  const segments = [];
  let pending = [];
  let size = 0;
  for (const block of content) {
    if (block?.type === "thinking" || block?.type === "redacted_thinking") {
      const replayable = replayableBlock(block);
      if (!replayable) return null;
      pending.push(replayable);
      size += blockSize(replayable);
    } else if (block?.type === "tool_use" && typeof block.id === "string" && block.id) {
      segments.push({ toolUseId: block.id, blocks: pending });
      pending = [];
    }
  }
  if (!segments.length || pending.length || size === 0 || size > MAX_ENTRY_CHARS) return null;
  return { segments, size };
}

export function storeClaudeThinking({ content, ...scope }) {
  const binding = bindingKey(scope);
  if (!binding || !Array.isArray(content)) return false;
  const collected = collectSegments(content);
  if (!collected) return false;

  const now = Date.now();
  for (const { toolUseId } of collected.segments) {
    const key = entryKey(binding, toolUseId);
    deleteKey(key);
    entries.set(key, { binding, segments: collected.segments, size: collected.size, expiresAt: now + TTL_MS });
    totalChars += collected.size;
  }
  prune(now);
  return true;
}

export function restoreClaudeThinking({ toolUseIds, ...scope }) {
  const binding = bindingKey(scope);
  if (!binding || !Array.isArray(toolUseIds)) return null;
  prune(Date.now());
  for (const id of toolUseIds) {
    const entry = entries.get(entryKey(binding, id));
    if (entry) return entry.segments.map((s) => ({ toolUseId: s.toolUseId, blocks: s.blocks.map((b) => ({ ...b })) }));
  }
  return null;
}

export function forgetClaudeThinking({ toolUseIds, ...scope }) {
  const binding = bindingKey(scope);
  if (!binding || !Array.isArray(toolUseIds)) return;
  const doomed = new Set();
  for (const id of toolUseIds) {
    const entry = entries.get(entryKey(binding, id));
    if (entry) for (const segment of entry.segments) doomed.add(segment.toolUseId);
  }
  for (const id of doomed) deleteKey(entryKey(binding, id));
}

function seenKey(provider, model, signature) {
  const normalizedModel = normalizeModel(model);
  if (!provider || !normalizedModel || typeof signature !== "string" || !signature) return null;
  return [provider, normalizedModel, createHash("sha256").update(signature).digest("hex")].join(SEPARATOR);
}

export function rememberClaudeSignatures({ content, provider, model }) {
  if (!Array.isArray(content)) return;
  const now = Date.now();
  for (const block of content) {
    const key = seenKey(provider, model, thinkingSignature(block));
    if (!key) continue;
    seenSignatures.delete(key);
    seenSignatures.set(key, now + SEEN_TTL_MS);
  }
  for (const [key, expiresAt] of seenSignatures) {
    if (expiresAt > now && seenSignatures.size <= MAX_SEEN) break;
    seenSignatures.delete(key);
  }
}

export function isKnownClaudeSignature({ signature, provider, model }) {
  const key = seenKey(provider, model, signature);
  const expiresAt = key ? seenSignatures.get(key) : undefined;
  return expiresAt !== undefined && expiresAt > Date.now();
}

export function knownClaudeSignaturesIn({ messages, provider, model }) {
  if (!Array.isArray(messages)) return [];
  return messages
    .flatMap((message) => message?.content)
    .map(thinkingSignature)
    .filter((signature) => isKnownClaudeSignature({ signature, provider, model }));
}

const THINKING_REJECTED_RE = [
  /invalid\s+[`'"]?signature[`'"]?\s+in\s+[`'"]?thinking[`'"]?\s+block/i,
  /thinking[`'"]?\s+or\s+[`'"]?redacted_thinking[`'"]?\s+blocks\s+in\s+the\s+latest\s+assistant\s+message\s+cannot\s+be\s+modified/i,
];

function replayFingerprint(block) {
  const replayable = replayableBlock(block);
  if (!replayable) return null;
  return `${replayable.type}${SEPARATOR}${thinkingSignature(replayable)}`;
}

export function completeClaudeThinking({ content, ...scope }) {
  const toolUseIds = content.filter((block) => block.type === "tool_use").map((block) => block.id);
  const segments = (restoreClaudeThinking({ toolUseIds, ...scope }) ?? [])
    .filter(({ toolUseId, blocks }) => blocks.length && toolUseIds.includes(toolUseId));
  const stored = new Set(segments.flatMap(({ blocks }) => blocks.map(replayFingerprint)));
  const sent = new Set(content.map(replayFingerprint));
  if ([...stored].every((fingerprint) => sent.has(fingerprint))) return { content, restored: [] };

  const blocksByToolUse = new Map(segments.map(({ toolUseId, blocks }) => [toolUseId, blocks]));
  const completed = [];
  let stepStart = 0;
  for (const block of content) {
    if (stored.has(replayFingerprint(block))) continue;
    if (block.type === "tool_use") {
      completed.splice(stepStart, 0, ...(blocksByToolUse.get(block.id) ?? []));
      stepStart = completed.length + 1;
    }
    completed.push(block);
  }
  return { content: completed, restored: segments };
}

export async function buildThinkingRecoveryBody(response, body, restoredTurns) {
  if (!Array.isArray(body?.messages) || !restoredTurns?.length) return null;
  const errorText = await response.clone().text();
  if (!THINKING_REJECTED_RE.some((re) => re.test(errorText))) return null;

  const restored = new Map(restoredTurns.map(({ toolUseId, blocks }) => [toolUseId, new Set(blocks.map(replayFingerprint))]));
  let removed = 0;
  const messages = body.messages.map((message) => {
    if (message?.role !== "assistant" || !Array.isArray(message.content)) return message;
    let owned;
    const content = message.content.toReversed().filter(block => {
      if (block?.type === "tool_use") owned = restored.get(block.id);
      return !owned?.has(replayFingerprint(block));
    }).reverse();
    removed += message.content.length - content.length;
    return content.length === message.content.length ? message : { ...message, content };
  });
  return removed ? { ...body, messages } : null;
}

export function clearClaudeThinkingStore() {
  entries.clear();
  seenSignatures.clear();
  totalChars = 0;
}

export function getClaudeThinkingStoreSize() {
  return entries.size;
}
