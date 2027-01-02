import { inspect } from "node:util";
import * as fc from "fast-check";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import * as library from "@regent/providers";
import { generateCodeChallenge } from "@/lib/oauth/utils/pkce.js";

const MARK = "PLANTED";
const ACCESS_TOKEN = `sk-ant-oat01-${MARK}-access`;
const REFRESH_TOKEN = `sk-ant-ort01-${MARK}-refresh`;
const CODE = `${MARK}-code`;
const VERIFIER = `${MARK}-verifier`;
const SECRETS = [ACCESS_TOKEN, REFRESH_TOKEN, CODE, VERIFIER];
const CLI_VERSION = "99.1.234";
const REDIRECT = "http://localhost/callback";

const secretsIn = (text) => text.split(MARK).length - 1;
const asJson = (value) => JSON.stringify(value) ?? "";
const everyTextOf = (value) =>
  `${inspect(value, { depth: null })}\n${String(value)}\n${asJson(value)}`;

const chatOf = (request, secret) => ({
  model: "claude-opus-5-5",
  request,
  clientHeaders: { authorization: `Bearer ${secret}`, "x-api-key": secret, cookie: secret },
  hasSubscriptionToken: true,
});

const requestHiding = (request) => ({ hidden: [request, [...request.headers]] });

function preparedFor(request, provider, secret) {
  const limits = { maxOutput: 1000, thinkingOffType: null, forcedToolChoice: true };
  return library.prepareTranslatedClaudeRequest(request, provider, limits, [secret], new Map());
}

const describedOnce = (tools) =>
  library.describeKiroTools([tools].flat().map((tool) => ({ description: "Reads", ...tool })));

const kiroTurnsOf = (request) => [
  { userInputMessage: { content: asJson(request.access_token) } },
  {
    assistantResponseMessage: {
      content: asJson(request.refresh_token),
      toolUses: [
        { toolUseId: "kept", name: "Read", input: { value: request.content } },
        { toolUseId: "asText", name: asJson(request.system), input: request.metadata },
      ],
    },
  },
  {
    userInputMessage: {
      content: asJson(request.scope),
      userInputMessageContext: {
        toolResults: [
          { toolUseId: "kept", content: request.messages },
          { toolUseId: "asText", content: [request.account] },
        ],
      },
    },
  },
];

const CALLS = {
  KiroConversation: ({ content }) => ({
    echoed: [new library.KiroConversation([], content, [])],
  }),
  KiroTools: ({ tools }) => ({ echoed: [[...describedOnce(tools).originalNames.values()]] }),
  describeKiroTools: ({ tools }) => ({ echoed: [describedOnce(tools).specifications] }),
  emptyKiroTurnText: () => ({ hidden: [true, false].map(library.emptyKiroTurnText) }),
  kiroImage: ({ content }) => ({
    echoed: [library.kiroImage({ mimeType: "image/png", base64: asJson(content) })],
  }),
  orderKiroConversation(request) {
    const tools = library.describeKiroTools([{ name: "Read" }]);
    const ordered = library.orderKiroConversation(kiroTurnsOf(request), "claude-opus-5-5", tools);
    const { history, currentMessage, problems } = ordered;
    expect(asJson(history)).toContain('"toolUseId":"kept"');
    return { echoed: [[history, currentMessage]], hidden: [problems] };
  },
  ClaudeHttpRequest: (_, { secret }) => ({
    hidden: [new library.ClaudeHttpRequest("POST", REDIRECT, new Map(), () => secret)],
  }),
  CleanedClaudeRequest: (request) => ({
    echoed: [new library.CleanedClaudeRequest(request, []).request],
  }),
  PreparedClaudeRequest: (request) => ({
    echoed: [new library.PreparedClaudeRequest(request, [], []).request],
  }),
  RenamedClaudeRequest: (request) => ({
    echoed: [new library.RenamedClaudeRequest(request, new Map()).request],
  }),
  claudeAccountIdIn: (request) => ({ hidden: [library.claudeAccountIdIn(request)] }),
  claudeAuthorizeUrl: (_, { secret }) => ({
    hidden: [library.claudeAuthorizeUrl(REDIRECT, "state", generateCodeChallenge(secret))],
  }),
  claudeCliVersionIn: (request, { secret }) => ({
    hidden: [
      library.claudeCliVersionIn(request, CLI_VERSION),
      library.claudeCliVersionIn({ version: secret }, CLI_VERSION),
    ],
  }),
  claudeCliVersionRequest: () => requestHiding(library.claudeCliVersionRequest()),
  claudeCodeHeaders(request, { secret }) {
    const headers = library.claudeCodeHeaders(chatOf(request, secret), "linux", "x64");
    const { "x-claude-code-session-id": clientSession, ...others } = Object.fromEntries(headers);
    return { echoed: [clientSession], hidden: [others] };
  },
  claudeProfileRequest() {
    const request = library.claudeProfileRequest(ACCESS_TOKEN, CLI_VERSION, "cli");
    const { Authorization, ...otherHeaders } = Object.fromEntries(request.headers);
    expect(Authorization).toBe(`Bearer ${ACCESS_TOKEN}`);
    return { hidden: [request, otherHeaders] };
  },
  claudeTokenExchangeRequest: () =>
    requestHiding(library.claudeTokenExchangeRequest(CODE, REDIRECT, VERIFIER, "state")),
  claudeTokenRefreshRequest: () => requestHiding(library.claudeTokenRefreshRequest(REFRESH_TOKEN)),
  claudeTokensIn: (reply) => ({ echoed: [library.claudeTokensIn(reply)] }),
  cleanClaudeMessages(request, { secret }) {
    const cleaned = library.cleanClaudeMessages(request, "claude", [secret]);
    const { unknownSignaturePrefixes } = library.cleanClaudeMessages(request, "claude", []);
    return { echoed: [cleaned.request], hidden: [unknownSignaturePrefixes] };
  },
  cleanClaudeParameters: (request) => ({
    echoed: [library.cleanClaudeParameters(request, { forcedToolChoice: false })],
  }),
  clientBetaFlags: (request, { secret }) => ({
    hidden: [library.clientBetaFlags(chatOf(request, secret))],
  }),
  customAnthropicHeaders: (request, { secret }) => ({
    hidden: [true, false].map((reachesAnthropic) => [
      ...library.customAnthropicHeaders(chatOf(request, secret), reachesAnthropic),
    ]),
  }),
  hasClaudeBillingHeader: (request) => ({ hidden: [library.hasClaudeBillingHeader(request)] }),
  isClaudeCliVersion: (_, { secret }) => ({ hidden: [library.isClaudeCliVersion(secret)] }),
  isClaudeSubscriptionToken: (_, { secret }) => ({
    hidden: [library.isClaudeSubscriptionToken(secret)],
  }),
  markClaudeCache: (request) => ({ echoed: [library.markClaudeCache(request, true)] }),
  prepareTranslatedClaudeRequest(request, { secret }) {
    const prepared = ["claude", "anthropic-compatible-demo"].map((provider) =>
      preparedFor(request, provider, secret),
    );
    return {
      echoed: prepared.map((result) => result.request),
      hidden: prepared.map((result) => result.unknownSignaturePrefixes),
    };
  },
  refreshedClaudeTokensIn: (reply) => ({
    echoed: [library.refreshedClaudeTokensIn(reply, REFRESH_TOKEN)],
  }),
  renameClaudeTools(request) {
    const renamed = library.renameClaudeTools(request);
    return { echoed: [renamed.request, [...renamed.originalNames.values()]] };
  },
  restoreClaudeToolNameInChunk: (chunk, { names }) => ({
    echoed: [library.restoreClaudeToolNameInChunk(chunk, names)],
  }),
  restoreClaudeToolNames: (reply, { names }) => ({
    echoed: [library.restoreClaudeToolNames(reply, names)],
  }),
  signClaudeRequest(request) {
    const signed = library.signClaudeRequest(request, CLI_VERSION, "cli");
    return { echoed: [signed], hidden: [signed.system[0].text] };
  },
  withClaudeBillingHeader: (request) => ({
    echoed: [library.withClaudeBillingHeader(request, CLI_VERSION, "cli")],
  }),
  withClaudeCliVersion: (_, { secret }) => ({
    echoed: [library.withClaudeCliVersion(`claude-cli/2.1.0 ${secret}`, CLI_VERSION)],
  }),
  withClaudeIdentity: (request, { secret }) => ({
    echoed: [library.withClaudeIdentity(request, secret, null, secret)],
    hidden: [library.withClaudeIdentity({ messages: [] }, secret, null, secret)],
  }),
  withMissingClaudeUserId: (request, { secret }) => ({
    echoed: [library.withMissingClaudeUserId(request, secret, secret, "random")],
    hidden: [library.withMissingClaudeUserId({ messages: [] }, secret, secret, "random")],
  }),
  withoutClaudeBillingHeader: (request) => ({
    echoed: [library.withoutClaudeBillingHeader(request)],
  }),
  withoutClaudeBillingLines: ({ system }) => ({
    echoed: [library.withoutClaudeBillingLines(system)],
  }),
};

const secret = fc.constantFrom(...SECRETS);
const { value: anything, block } = fc.letrec((tie) => ({
  value: fc.oneof(
    { maxDepth: 6 },
    secret,
    fc.constant(null),
    tie("block"),
    fc.array(tie("value"), { maxLength: 3 }),
  ),
  block: fc.record(
    {
      type: fc.oneof(
        secret,
        fc.constantFrom("tool_use", "tool_result", "tool_reference", "tool"),
        fc.constantFrom("text", "thinking", "redacted_thinking", "server_tool_use"),
      ),
      name: fc.oneof(secret, fc.constant(`${ACCESS_TOKEN}_ide`), tie("value")),
      tool_name: fc.oneof(secret, tie("value")),
      text: tie("value"),
      signature: tie("value"),
      cache_control: tie("value"),
      content: tie("value"),
    },
    { requiredKeys: [] },
  ),
}));
const blocks = fc.oneof(fc.array(block, { minLength: 1, maxLength: 3 }), anything);
const reference = fc.record({ type: fc.constant("tool_reference"), tool_name: secret });
const toolResult = fc.record({
  type: fc.constant("tool_result"),
  content: fc.array(fc.oneof(reference, block), { minLength: 1, maxLength: 3 }),
});
const message = fc.record({
  role: fc.constantFrom("user", "assistant", "system", undefined),
  content: fc.oneof(fc.tuple(toolResult), blocks),
});
const inputs = fc.record({
  type: fc.oneof(fc.constant("content_block_start"), secret),
  content_block: fc.oneof(
    fc.record({ type: fc.constant("tool_use"), name: secret }),
    block,
    anything,
  ),
  tools: fc.oneof(fc.array(fc.record({ name: secret }), { minLength: 1, maxLength: 3 }), blocks),
  tool_choice: fc.oneof(block, anything),
  messages: fc.oneof(fc.array(message, { minLength: 1, maxLength: 3 }), anything),
  content: blocks,
  metadata: fc.record({
    user_id: fc.oneof(
      secret,
      secret.map((value) => `{${value}`),
      secret.map((value) => `{"session_id":"${value}"}`),
    ),
  }),
  account: fc.record({ uuid: secret }),
  system: fc.oneof(
    blocks,
    secret.map((value) => `x-anthropic-billing-header: ${value}`),
  ),
  access_token: anything,
  refresh_token: anything,
  expires_in: anything,
  scope: anything,
});
const others = fc.record({
  secret,
  names: fc.constantFrom(null, new Map([[`${ACCESS_TOKEN}_ide`, ACCESS_TOKEN]])),
});

describe("the secrets given to the Kotlin library", () => {
  afterEach(() => vi.restoreAllMocks());

  it.each(Object.keys(library))("show up in no output, log or error of %s", async (name) => {
    expect(CALLS).toHaveProperty(name);
    const written = ["log", "info", "warn", "error", "debug"].map((level) =>
      vi.spyOn(console, level).mockImplementation(() => {}),
    );

    await fc.assert(
      fc.property(inputs, others, (input, other) => {
        const { echoed = [], hidden = [] } = CALLS[name](input, other);
        for (const output of hidden) expect(secretsIn(everyTextOf(output))).toBe(0);
        for (const output of echoed) {
          expect(secretsIn(asJson(output))).toBeLessThanOrEqual(secretsIn(asJson(input)));
        }
      }),
    );

    for (const spy of written) expect(spy).not.toHaveBeenCalled();
  });

  it("are in the body of the request that needs them", () => {
    const exchange = library.claudeTokenExchangeRequest(CODE, REDIRECT, VERIFIER, "state");
    const refresh = library.claudeTokenRefreshRequest(REFRESH_TOKEN);

    expect(SECRETS.filter((value) => exchange.body().includes(value))).toEqual([CODE, VERIFIER]);
    expect(SECRETS.filter((value) => refresh.body().includes(value))).toEqual([REFRESH_TOKEN]);
  });

  it("come back from a token reply only as its tokens", () => {
    const reply = {
      access_token: ACCESS_TOKEN,
      refresh_token: REFRESH_TOKEN,
      code: CODE,
      code_verifier: VERIFIER,
    };
    const tokens = { accessToken: ACCESS_TOKEN, refreshToken: REFRESH_TOKEN };

    expect(library.claudeTokensIn(reply)).toEqual(tokens);
    expect(library.refreshedClaudeTokensIn(reply, CODE)).toEqual(tokens);
  });
});
