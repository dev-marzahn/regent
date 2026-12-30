import { claudeAccountIdIn, claudeProfileRequest } from "@regent/providers";
import { CLAUDE_CODE_ENTRYPOINT } from "../providers/shared.js";
import { getClaudeCliVersion } from "./claudeCliVersion.js";
import { proxyAwareFetch } from "./proxyFetch.js";

const ACCOUNT_ID_TTL_MS = 12 * 60 * 60 * 1000;
const LOOKUP_RETRY_MS = 5 * 60 * 1000;
const LOOKUP_TIMEOUT_MS = 5000;

const lookups = new Map();

const reconnectEpochOf = (credentials) => credentials?.providerSpecificData?.reconnectEpoch ?? null;

function lastLookup(credentials) {
  const lookup = lookups.get(credentials?.connectionId);
  return lookup && lookup.epoch === reconnectEpochOf(credentials) ? lookup : undefined;
}

export function claudeAccountIdOf(credentials) {
  return lastLookup(credentials)?.accountId ?? null;
}

async function fetchAccountId({ method, url, headers }, proxyOptions) {
  const signal = AbortSignal.timeout(LOOKUP_TIMEOUT_MS);
  const request = { method, headers: Object.fromEntries(headers), signal };
  const response = await proxyAwareFetch(url, request, proxyOptions);
  if (!response.ok) return null;
  return claudeAccountIdIn(await response.json().catch(() => null));
}

export async function ensureClaudeAccountId(credentials, proxyOptions = null, log = null) {
  const connectionId = credentials?.connectionId;
  if (!connectionId) return;
  const last = lastLookup(credentials);
  if (last?.pending) return last.pending;
  const freshForMs = last?.accountId ? ACCOUNT_ID_TTL_MS : LOOKUP_RETRY_MS;
  if (last && Date.now() - last.fetchedAt < freshForMs) return;

  const profileRequest = claudeProfileRequest(
    credentials.accessToken,
    getClaudeCliVersion(),
    CLAUDE_CODE_ENTRYPOINT,
  );
  if (!profileRequest) return;

  const epoch = reconnectEpochOf(credentials);
  const pending = fetchAccountId(profileRequest, proxyOptions)
    .catch((error) => {
      log?.warn?.("CLAUDE", `account identity lookup failed: ${error?.message || error}`);
      return null;
    })
    .then((accountId) => {
      lookups.set(connectionId, {
        accountId: accountId ?? last?.accountId ?? null,
        fetchedAt: Date.now(),
        epoch,
      });
    });
  lookups.set(connectionId, { ...last, pending, epoch });
  return pending;
}
