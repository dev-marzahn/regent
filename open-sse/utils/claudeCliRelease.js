import {
  claudeCliVersionIn,
  claudeCliVersionRequest,
  isClaudeCliVersion,
  withClaudeCliVersion,
} from "@regent/providers";
import { CLAUDE_CLI_VERSION } from "../providers/shared.js";

const LOOKUP_INTERVAL_MS = 6 * 60 * 60 * 1000;
const RETRY_INTERVAL_MS = 10 * 60 * 1000;
const LOOKUP_TIMEOUT_MS = 3000;

const pinned = process.env.CLAUDE_CLI_VERSION;
const isPinned = isClaudeCliVersion(pinned);

let version = isPinned ? pinned : CLAUDE_CLI_VERSION;
let nextLookupAt = 0;
let pendingLookup = null;

export const getClaudeCliVersion = () => version;

async function fetchVersion(send) {
  const { method, url, headers } = claudeCliVersionRequest();
  const signal = AbortSignal.timeout(LOOKUP_TIMEOUT_MS);
  const response = await send(url, { method, headers: Object.fromEntries(headers), signal });
  return response.ok ? claudeCliVersionIn(await response.json(), CLAUDE_CLI_VERSION) : null;
}

async function lookUpVersion(send) {
  const found = await fetchVersion(send).catch(() => null);
  version = found ?? version;
  nextLookupAt = Date.now() + (found ? LOOKUP_INTERVAL_MS : RETRY_INTERVAL_MS);
  pendingLookup = null;
}

export async function refreshClaudeCliVersion(send) {
  if (isPinned || Date.now() < nextLookupAt) return;
  pendingLookup ??= lookUpVersion(send);
  await pendingLookup;
}

const withVersion = ([name, value]) => [
  name,
  typeof value === "string" ? withClaudeCliVersion(value, version) : value,
];

export function withCurrentClaudeCliVersion(headers) {
  if (headers instanceof Headers) return new Headers([...headers].map(withVersion));
  if (Array.isArray(headers)) return headers.map(withVersion);
  return Object.fromEntries(Object.entries(headers).map(withVersion));
}
