import { beforeEach, describe, expect, it, vi } from "vite-plus/test";

const send = vi.hoisted(() => vi.fn());

vi.mock("../../open-sse/utils/proxyFetch.js", async (importOriginal) => ({
  ...(await importOriginal()),
  proxyAwareFetch: send,
}));

import { signClaudeRequest } from "@regent/providers";
import { DefaultExecutor } from "../../open-sse/executors/default.js";
import { CLAUDE_CODE_ENTRYPOINT } from "../../open-sse/providers/shared.js";
import { FORMATS } from "../../open-sse/translator/formats.js";
import { translateRequest } from "../../open-sse/translator/index.js";
import { getClaudeCliVersion } from "../../open-sse/utils/claudeCliVersion.js";

const PROVIDER = "anthropic-compatible-lab";
const MODEL = "claude-sonnet-4-5";
const CONNECTION_ID = "connection-1";
const IDENTITY = "You are Claude Code, Anthropic's official CLI for Claude.";
const INSTRUCTIONS = "Answer in one sentence.";
const CLIENT_BILLING =
  "x-anthropic-billing-header: cc_version=2.1.300.abc; cc_entrypoint=cli; cch=1a2b3;";

const SUBSCRIPTION_KEY = { apiKey: "sk-ant-oat01-invented" };
const SUBSCRIPTION_SIGN_IN = { accessToken: "sk-ant-oat01-invented" };
const PLAIN_KEY = { apiKey: "sk-ant-api03-invented" };
const AUTH_HEADERS = ["authorization", "x-api-key"];

const ANTHROPIC = "https://api.anthropic.com/v1";
const GATEWAY = "https://gateway.example/v1";
const OWN_ADDRESSES = [
  ["Anthropic's own address", ANTHROPIC],
  ["no address", undefined],
];
const OTHER_ADDRESSES = [
  GATEWAY,
  "https://api.anthropic.com.example/v1",
  "http://api.anthropic.com/v1",
];

const textBlock = (text) => ({ type: "text", text });
const messages = [{ role: "user", content: "Hello Claude, please list the files here" }];
const fromClaudeClient = (system) => ({ model: MODEL, max_tokens: 1024, system, messages });
const fromChatClient = () => ({
  model: MODEL,
  messages: [{ role: "system", content: INSTRUCTIONS }, ...messages],
});

const passedThrough = (body) => body;
const translatedFrom = (format) => (body, credentials) =>
  translateRequest(
    format,
    FORMATS.CLAUDE,
    MODEL,
    body,
    false,
    credentials,
    PROVIDER,
    null,
    [],
    CONNECTION_ID,
  );

const billedClaudeRequest = () =>
  fromClaudeClient([textBlock(CLIENT_BILLING), textBlock(INSTRUCTIONS)]);
const REQUESTS = [
  ["passed through", passedThrough, billedClaudeRequest],
  ["translated from Claude's format", translatedFrom(FORMATS.CLAUDE), billedClaudeRequest],
  ["translated from chat", translatedFrom(FORMATS.OPENAI), fromChatClient],
];

async function requestSent({ prepare, request, key, baseUrl, connectionId = CONNECTION_ID }) {
  const credentials = {
    ...key,
    connectionId,
    rawHeaders: {},
    providerSpecificData: { baseUrl },
  };
  const body = prepare(request, credentials);
  await new DefaultExecutor(PROVIDER).execute({ model: MODEL, body, stream: false, credentials });
  return send.mock.lastCall[1];
}

const bodySent = async (options) => (await requestSent(options)).body;

async function authHeadersSent(key, baseUrl) {
  const request = fromClaudeClient([textBlock(INSTRUCTIONS)]);
  const { headers } = await requestSent({ prepare: passedThrough, request, key, baseUrl });
  const auth = [...new Headers(headers)].filter(([name]) => AUTH_HEADERS.includes(name));
  return Object.fromEntries(auth);
}

const systemTexts = (body) => JSON.parse(body).system.map(({ text }) => text);
const signedAgain = (body) =>
  JSON.stringify(
    signClaudeRequest(JSON.parse(body), getClaudeCliVersion(), CLAUDE_CODE_ENTRYPOINT),
  );

describe("a request to a custom Anthropic provider", () => {
  beforeEach(() => {
    send.mockReset();
    send.mockImplementation(async () => Response.json({}));
  });

  describe.each(REQUESTS)("%s", (_, prepare, request) => {
    it.each([
      ["Anthropic's own address", ANTHROPIC, SUBSCRIPTION_KEY],
      ["no address", undefined, SUBSCRIPTION_KEY],
      ["Anthropic's own address, signed in", ANTHROPIC, SUBSCRIPTION_SIGN_IN],
    ])("is signed as Claude Code's with a subscription token at %s", async (_, baseUrl, key) => {
      const body = await bodySent({ prepare, request: request(), key, baseUrl });

      const [billing, identity, ...rest] = systemTexts(body);
      expect(billing).toMatch(/^x-anthropic-billing-header: /);
      expect(identity).toBe(IDENTITY);
      expect(rest).toEqual([INSTRUCTIONS]);
      expect(signedAgain(body)).toBe(body);
      expect(JSON.parse(JSON.parse(body).metadata.user_id)).toMatchObject({
        device_id: expect.stringMatching(/^[0-9a-f]{64}$/),
        session_id: expect.stringMatching(/^[0-9a-f-]{36}$/),
      });
    });

    it.each([
      ["a subscription token", SUBSCRIPTION_KEY],
      ["a subscription sign-in", SUBSCRIPTION_SIGN_IN],
      ["a plain API key", PLAIN_KEY],
    ])("carries no billing header to another address with %s", async (_, key) => {
      for (const baseUrl of OTHER_ADDRESSES) {
        const body = await bodySent({ prepare, request: request(), key, baseUrl });

        expect(body, baseUrl).not.toContain("x-anthropic-billing-header");
        expect(systemTexts(body), baseUrl).toContain(INSTRUCTIONS);
      }
    });
  });

  it.each(OWN_ADDRESSES)("sends one auth header, chosen by the key, at %s", async (_, baseUrl) => {
    const bearer = { authorization: "Bearer sk-ant-oat01-invented" };
    expect(await authHeadersSent(SUBSCRIPTION_KEY, baseUrl)).toEqual(bearer);
    expect(await authHeadersSent(SUBSCRIPTION_SIGN_IN, baseUrl)).toEqual(bearer);
    expect(await authHeadersSent(PLAIN_KEY, baseUrl)).toEqual({
      "x-api-key": "sk-ant-api03-invented",
    });
  });

  it.each(OTHER_ADDRESSES)("sends an API key in both auth headers to %s", async (baseUrl) => {
    for (const key of [SUBSCRIPTION_KEY, PLAIN_KEY]) {
      expect(await authHeadersSent(key, baseUrl)).toEqual({
        authorization: `Bearer ${key.apiKey}`,
        "x-api-key": key.apiKey,
      });
    }
  });

  describe.each([
    ["a string", (text) => text],
    ["one block", (text) => [textBlock(text)]],
  ])("whose instructions are %s", (_, systemOf) => {
    const systemSent = async (text, key, baseUrl) => {
      const request = fromClaudeClient(systemOf(text));
      const body = await bodySent({ prepare: passedThrough, request, key, baseUrl });
      return JSON.parse(body).system;
    };

    it.each([
      ["the billing line", `${CLIENT_BILLING}\n`],
      ["two billing lines", `${CLIENT_BILLING}\n${CLIENT_BILLING}\n`],
    ])("keeps those that follow %s in the same text", async (_, billing) => {
      const text = `${billing}${INSTRUCTIONS}`;

      expect(await systemSent(text, PLAIN_KEY, GATEWAY)).toEqual(systemOf(INSTRUCTIONS));
      expect(await systemSent(text, SUBSCRIPTION_KEY, ANTHROPIC)).toEqual([
        textBlock(expect.stringMatching(/^x-anthropic-billing-header: /)),
        textBlock(IDENTITY),
        textBlock(INSTRUCTIONS),
      ]);
    });

    it("carries no system to another address when it held only the billing line", async () => {
      for (const billing of [`${CLIENT_BILLING}\n\n`, CLIENT_BILLING.toUpperCase()]) {
        expect(await systemSent(billing, PLAIN_KEY, GATEWAY)).toBeUndefined();
      }
    });
  });

  it.each([
    ["a blank text", " \n", undefined],
    [
      "a blank block beside instructions",
      [textBlock(" \n"), textBlock(INSTRUCTIONS)],
      [textBlock(INSTRUCTIONS)],
    ],
  ])("carries no blank system text to another address: %s", async (_, system, sent) => {
    const request = fromClaudeClient(system);
    const body = await bodySent({
      prepare: passedThrough,
      request,
      key: PLAIN_KEY,
      baseUrl: GATEWAY,
    });

    expect(JSON.parse(body).system).toEqual(sent);
  });

  it.each([[5], [null], [{}], [[null]], [[5]], [[{ type: "text" }]], [[{ text: 5 }]]])(
    "goes out with its messages when its system is %j",
    async (system) => {
      for (const [key, baseUrl] of [
        [PLAIN_KEY, GATEWAY],
        [SUBSCRIPTION_KEY, ANTHROPIC],
      ]) {
        const request = fromClaudeClient(system);
        const body = await bodySent({ prepare: passedThrough, request, key, baseUrl });
        expect(JSON.parse(body).messages, baseUrl).toEqual(messages);
      }
    },
  );

  describe("and the account behind its token", () => {
    const ACCOUNT_ID = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
    const bodySentFrom = (connectionId, key, baseUrl) => {
      const request = billedClaudeRequest();
      return bodySent({ prepare: passedThrough, request, key, baseUrl, connectionId });
    };

    beforeEach(() => {
      send.mockImplementation(async () => Response.json({ account: { uuid: ACCOUNT_ID } }));
    });

    it("names the account of a subscription sign-in at Anthropic's own address", async () => {
      const body = await bodySentFrom("signed-in", SUBSCRIPTION_SIGN_IN, ANTHROPIC);

      expect(JSON.parse(JSON.parse(body).metadata.user_id).account_uuid).toBe(ACCOUNT_ID);
    });

    it.each([
      ["a sign-in at another address", SUBSCRIPTION_SIGN_IN, GATEWAY],
      ["a token stored as an API key", SUBSCRIPTION_KEY, ANTHROPIC],
    ])("looks up no account for %s", async (connection, key, baseUrl) => {
      await bodySentFrom(connection, key, baseUrl);

      expect(send).toHaveBeenCalledTimes(1);
    });
  });

  it("stays as the client sent it with a plain API key at Anthropic's own address", async () => {
    const request = { ...billedClaudeRequest(), top_k: 40, temperature: 0.7, top_p: 0.5 };
    const body = await bodySent({
      prepare: passedThrough,
      request,
      key: PLAIN_KEY,
      baseUrl: ANTHROPIC,
    });

    expect(JSON.parse(body)).toEqual(request);
  });
});
