import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeEach, describe, expect, it, vi } from "vite-plus/test";

const { host, send } = vi.hoisted(() => {
  delete process.env.CLAUDE_CLI_VERSION;
  return { host: { platform: "linux", arch: "x64" }, send: vi.fn() };
});

vi.mock("os", async (importOriginal) => ({
  ...(await importOriginal()),
  platform: () => host.platform,
  arch: () => host.arch,
}));

vi.mock("../../open-sse/utils/proxyFetch.js", async (importOriginal) => ({
  ...(await importOriginal()),
  proxyAwareFetch: send,
}));

import { DefaultExecutor } from "../../open-sse/executors/default.js";
import { getCapabilitiesForModel } from "../../open-sse/providers/capabilities.js";
import { CLAUDE_CODE_ENTRYPOINT } from "../../open-sse/providers/shared.js";
import {
  clearClaudeThinkingStore,
  rememberClaudeSignatures,
  storeClaudeThinking,
} from "../../open-sse/services/claudeThinkingStore.js";
import { refreshClaudeOAuthToken } from "../../open-sse/services/tokenRefresh.js";
import { asksForOneHourOnMessages } from "../../open-sse/translator/formats/claudeCacheMarkers.js";
import { ensureClaudeAccountId } from "../../open-sse/utils/claudeAccountId.js";
import {
  getClaudeCliVersion,
  refreshClaudeCliVersion,
  withCurrentClaudeCliVersion,
} from "../../open-sse/utils/claudeCliRelease.js";
import { applyCloaking, finalizeClaudeRequest } from "../../open-sse/utils/claudeCodeRequest.js";
import { cleanPassedThroughRequest } from "../../open-sse/utils/claudePassthrough.js";
import { prepareTranslatedRequest } from "../../open-sse/utils/claudeTranslated.js";
import { resolveSessionId } from "../../open-sse/utils/sessionManager.js";
import { exchangeTokens, getProvider } from "@/lib/oauth/providers/index.js";
import { generateCodeChallenge } from "@/lib/oauth/utils/pkce.js";
import {
  cleanClaudeParameters,
  markClaudeCache,
  renameClaudeTools,
  restoreClaudeToolNameInChunk,
  restoreClaudeToolNames,
  signClaudeRequest,
  withClaudeIdentity,
} from "@regent/providers";

const GOLDEN_DIR = join(
  import.meta.dirname,
  "../../kotlin/providers/src/commonTest/golden/claude-code",
);
const ANOTHER_ADDRESS = "https://gateway.example/v1";
const LONGER_THAN_ANY_CACHE_MS = 24 * 60 * 60 * 1000;
let fixtureTime = Date.now();

const reply = ({ status, body }) => new Response(body, { status });
const toMap = (names) => names && new Map(Object.entries(names));

function sentRequest() {
  const call = send.mock.lastCall;
  if (!call) return null;
  const [url, { method, headers, body = null }] = call;
  return { method, url, headers: Object.entries(headers), body };
}

async function adoptCliVersion(version) {
  await refreshClaudeCliVersion(async () => Response.json({ version }));
  expect(getClaudeCliVersion()).toBe(version);
}

async function signedInCredentials(input, body) {
  const { accessToken, apiKey, connectionId, baseUrl, sessionId, accountUuid } = input;
  const credentials = {
    accessToken,
    apiKey,
    connectionId,
    rawHeaders: { "x-session-id": sessionId },
    providerSpecificData: { baseUrl, reconnectEpoch: fixtureTime },
  };
  expect(
    resolveSessionId({ headers: credentials.rawHeaders, body, connectionId, scope: "claude" }),
  ).toBe(sessionId);
  if (accountUuid) {
    send.mockResolvedValueOnce(Response.json({ account: { uuid: accountUuid } }));
    await ensureClaudeAccountId(credentials);
  }
  return credentials;
}

function expectModelCapabilities({ provider, capabilities }, { model }) {
  const { maxOutput, thinkingOffType, thinkingCanDisable, forcedToolChoice } =
    getCapabilitiesForModel(provider, model);
  expect(capabilities).toEqual({
    maxOutput,
    thinkingOffType: thinkingOffType ?? null,
    thinkingCanDisable: thinkingCanDisable !== false,
    forcedToolChoice: forcedToolChoice !== false,
  });
}

const SIGNATURE_STEPS = {
  sign({ body, cliVersion }) {
    const signed = signClaudeRequest(JSON.parse(body), cliVersion, CLAUDE_CODE_ENTRYPOINT);
    return JSON.stringify(signed);
  },
  async finalize(input) {
    const body = JSON.parse(input.body);
    expectModelCapabilities(input, body);
    await adoptCliVersion(input.cliVersion);
    const credentials = await signedInCredentials(input, body);
    return JSON.stringify(finalizeClaudeRequest(body, input.provider, credentials));
  },
};

const IDENTITY_STEPS = {
  identify({ body, connectionId, accountUuid, sessionId }) {
    return JSON.stringify(
      withClaudeIdentity(JSON.parse(body), connectionId, accountUuid, sessionId),
    );
  },
  async cloak({ body, accessToken, sessionId, cliVersion }) {
    await adoptCliVersion(cliVersion);
    return JSON.stringify(applyCloaking(JSON.parse(body), accessToken, sessionId));
  },
};

function recallEarlierReply({ earlierReply, provider, connectionId }, model) {
  if (!earlierReply) return;
  const captured = {
    content: JSON.parse(earlierReply).content,
    provider,
    model,
    connectionId,
  };
  rememberClaudeSignatures(captured);
  storeClaudeThinking(captured);
}

const MESSAGE_STEPS = {
  passthrough(input) {
    const body = JSON.parse(input.body);
    recallEarlierReply(input, body.model);
    const { provider, baseUrl = ANOTHER_ADDRESS } = input;
    const cleaned = cleanPassedThroughRequest(body, provider, {
      providerSpecificData: { baseUrl },
    });
    return JSON.stringify(markClaudeCache(cleaned, asksForOneHourOnMessages(body)));
  },
  translated(input) {
    const body = JSON.parse(input.body);
    expectModelCapabilities(input, body);
    recallEarlierReply(input, body.model);
    const { _restoredThinking: restoredThinking = null, ...prepared } = prepareTranslatedRequest(
      body,
      input.provider,
      { connectionId: input.connectionId },
    );
    return { body: JSON.stringify(prepared), restoredThinking };
  },
  parameters(input) {
    const body = JSON.parse(input.body);
    expectModelCapabilities(input, body);
    return JSON.stringify(cleanClaudeParameters(body, input.capabilities));
  },
};

const PARTS = {
  "tools-out"({ body }) {
    const { request, originalNames } = renameClaudeTools(JSON.parse(body));
    return {
      body: JSON.stringify(request),
      toolNames: originalNames.size > 0 ? Object.fromEntries(originalNames) : null,
    };
  },
  "tools-reply": ({ body, toolNames }) =>
    JSON.stringify(restoreClaudeToolNames(JSON.parse(body), toMap(toolNames))),
  "tools-stream": ({ chunks, toolNames }) =>
    chunks.map((chunk) =>
      JSON.stringify(restoreClaudeToolNameInChunk(JSON.parse(chunk), toMap(toolNames))),
    ),
  signature: (input) => SIGNATURE_STEPS[input.step](input),
  identity: (input) => IDENTITY_STEPS[input.step](input),
  messages: (input) => MESSAGE_STEPS[input.step](input),
  async "profile-request"({ accessToken, connectionId, cliVersion }) {
    await adoptCliVersion(cliVersion);
    send.mockResolvedValueOnce(Response.json({}));
    const providerSpecificData = { reconnectEpoch: fixtureTime };
    await ensureClaudeAccountId({ accessToken, connectionId, providerSpecificData });
    return sentRequest();
  },
  async headers(input) {
    const { provider, baseUrl, accessToken, apiKey, clientHeaders, stream, model, body } = input;
    await adoptCliVersion(input.cliVersion);
    Object.assign(host, { platform: input.platform, arch: input.arch });
    const credentials = {
      accessToken,
      apiKey,
      rawHeaders: Object.fromEntries(clientHeaders),
      providerSpecificData: { baseUrl },
    };
    const executor = new DefaultExecutor(provider);
    const url = executor.buildUrl(model, stream, 0, credentials);
    const headers = executor.buildHeaders(credentials, stream, url, model, JSON.parse(body));
    return Object.entries(withCurrentClaudeCliVersion(headers));
  },
  async "cli-version"({ headers, cliVersion }) {
    await adoptCliVersion(cliVersion);
    return Object.entries(withCurrentClaudeCliVersion(Object.fromEntries(headers)));
  },
  "sign-in"({ redirectUri, state, codeVerifier }) {
    const { config, buildAuthUrl } = getProvider("claude");
    const codeChallenge = generateCodeChallenge(codeVerifier);
    return { codeChallenge, url: buildAuthUrl(config, redirectUri, state, codeChallenge) };
  },
  async "token-exchange"(input) {
    const { code, redirectUri, codeVerifier, state } = input;
    send.mockResolvedValueOnce(reply(input.reply));
    const outcome = await exchangeTokens("claude", code, redirectUri, codeVerifier, state).then(
      (tokens) => ({ tokens }),
      ({ message }) => ({ error: message }),
    );
    return { request: sentRequest(), ...outcome };
  },
  async "token-refresh"(input) {
    const { refreshToken } = input;
    send.mockResolvedValueOnce(reply(input.reply));
    const tokens = await refreshClaudeOAuthToken(refreshToken);
    const request = sentRequest();

    send.mockReset();
    send.mockResolvedValueOnce(reply(input.reply));
    const executor = new DefaultExecutor("claude");
    expect(await executor.refreshCredentials({ refreshToken })).toEqual(tokens);
    expect(sentRequest()).toEqual(request);
    return { request, tokens };
  },
};

describe.each(Object.keys(PARTS))("Claude Code golden fixtures: %s", (part) => {
  beforeEach(() => {
    fixtureTime += LONGER_THAN_ANY_CACHE_MS;
    vi.useFakeTimers({ toFake: ["Date"], now: fixtureTime });
    vi.stubGlobal("fetch", send);
    send.mockReset();
    clearClaudeThinkingStore();
  });

  afterAll(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it.each(readdirSync(join(GOLDEN_DIR, part)))("%s", async (file) => {
    const path = join(GOLDEN_DIR, part, file);
    const { input } = JSON.parse(readFileSync(path, "utf8"));
    const expected = await PARTS[part](input);
    await expect(`${JSON.stringify({ input, expected }, null, 2)}\n`).toMatchFileSnapshot(path);
  });
});
