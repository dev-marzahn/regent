import { inspect } from "node:util";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

const PROVIDER = "anthropic-compatible-lab";
const saved = vi.hoisted(() => ({}));
const OTHER_CONNECTION = {
  id: "other",
  provider: "openai",
  providerSpecificData: { enabledModels: ["gpt-5"] },
};

vi.mock("@/models", async (importOriginal) => ({
  ...(await importOriginal()),
  getProviderNodeById: async () => saved.node,
  getProviderConnectionById: async () => saved.connection,
}));
vi.mock("@/lib/localDb", async (importOriginal) => ({
  ...(await importOriginal()),
  getProviderConnectionById: async () => saved.connection,
  updateProviderConnection: async () => ({}),
  getProviderConnections: async () => [saved.connection, OTHER_CONNECTION],
}));
vi.mock("open-sse/services/opencodeModels.js", async (importOriginal) => ({
  ...(await importOriginal()),
  createOpencodeFreeModelsResolver: () => async () => null,
}));
vi.mock("@/lib/network/connectionProxy", () => ({
  resolveConnectionProxyConfig: async () => ({}),
}));
vi.mock("@/dashboardGuard", () => ({ isLocalRequest: () => true }));

import { GET as listModels } from "@/app/api/providers/[id]/models/route.js";
import { testSingleConnection } from "@/app/api/providers/[id]/test/testUtils.js";
import { POST as checkKey } from "@/app/api/providers/validate/route.js";
import { POST as checkForm } from "@/app/api/provider-nodes/validate/route.js";
import { GET as listAllModels } from "@/app/api/v1/models/route.js";

const SUBSCRIPTION_TOKEN = "sk-ant-oat01-invented-subscription-token";
const PLAIN_KEY = "sk-ant-api03-invented-plain-key";

const ANTHROPIC = "https://api.anthropic.com/v1";
const OTHER_ADDRESSES = [
  "https://gateway.example/v1",
  "https://api.anthropic.com.example/v1",
  "http://api.anthropic.com/v1",
  "https://api.anthropic.com:8443/v1",
];

const post = (body) =>
  new Request("http://localhost/api", { method: "POST", body: JSON.stringify(body) });
const answerOf = async (reply) => (await reply).json();
const requestAllModels = () => listAllModels(new Request("http://localhost/api/v1/models"));

const CHECKS = [
  [
    "the key check",
    ["/v1/v1/messages"],
    (_, apiKey) => answerOf(checkKey(post({ provider: PROVIDER, apiKey }))),
  ],
  ["the connection test", ["/v1/v1/messages"], () => testSingleConnection("lab")],
  [
    "the model list",
    ["/v1/models"],
    () =>
      answerOf(
        listModels(new Request("http://localhost/api"), {
          params: Promise.resolve({ id: "lab" }),
        }),
      ),
  ],
  [
    "the check in the endpoint form",
    ["/v1/models", "/v1/chat/completions"],
    (baseUrl, apiKey) =>
      answerOf(
        checkForm(post({ type: "anthropic-compatible", baseUrl, apiKey, modelId: "claude" })),
      ),
  ],
  ["GET /v1/models", ["/v1/models"], () => answerOf(requestAllModels())],
];

const service = vi.fn();
const KEY_HEADERS = ["authorization", "x-api-key", "anthropic-beta"];

async function requestsSentBy(check, baseUrl, apiKey) {
  service.mockClear();
  saved.node = { baseUrl };
  saved.connection = {
    id: "lab",
    provider: PROVIDER,
    authType: "apikey",
    apiKey,
    providerSpecificData: { baseUrl },
  };
  const answer = await check(baseUrl, apiKey);
  const requests = service.mock.calls.map(([url, { headers }]) => ({
    path: new URL(url).pathname,
    keyHeaders: Object.fromEntries(
      [...new Headers(headers)].filter(([name]) => KEY_HEADERS.includes(name)),
    ),
  }));
  return { answer, requests };
}

describe.each(CHECKS)("%s of a custom Anthropic provider", (_, paths, check) => {
  beforeEach(() => {
    service.mockReset();
    service.mockImplementation(async () => new Response("no such path", { status: 404 }));
    vi.stubGlobal("fetch", service);
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.spyOn(console, "warn").mockImplementation(() => {});
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("sends a subscription token only as Bearer at Anthropic's own address", async () => {
    const { requests } = await requestsSentBy(check, ANTHROPIC, SUBSCRIPTION_TOKEN);

    const keyHeaders = {
      authorization: `Bearer ${SUBSCRIPTION_TOKEN}`,
      "anthropic-beta": "oauth-2025-04-20",
    };
    expect(requests).toEqual(paths.map((path) => ({ path, keyHeaders })));
  });

  it.each([
    [ANTHROPIC, PLAIN_KEY],
    ...OTHER_ADDRESSES.flatMap((address) => [
      [address, PLAIN_KEY],
      [address, SUBSCRIPTION_TOKEN],
    ]),
  ])("sends the key in both headers to %s with %s", async (baseUrl, apiKey) => {
    const { requests } = await requestsSentBy(check, baseUrl, apiKey);

    const keyHeaders = { authorization: `Bearer ${apiKey}`, "x-api-key": apiKey };
    expect(requests).toEqual(paths.map((path) => ({ path, keyHeaders })));
  });

  it("shows no token in the log or the answer when the service refuses and repeats it", async () => {
    const logged = [];
    for (const method of ["debug", "log", "info", "warn", "error"]) {
      vi.spyOn(console, method).mockImplementation((...entries) => logged.push(entries));
    }
    for (const status of [401, 403, 500]) {
      service.mockImplementation(async (_url, { headers }) =>
        Response.json({ error: { message: `refused ${inspect(headers)}` } }, { status }),
      );
      const { answer } = await requestsSentBy(check, ANTHROPIC, SUBSCRIPTION_TOKEN);

      expect(inspect([answer, logged], { depth: null })).not.toContain(SUBSCRIPTION_TOKEN);
    }
  });
});

describe("GET /v1/models with a custom provider", () => {
  const logged = [];
  const saveConnection = (provider) => {
    saved.connection = {
      id: "lab",
      provider,
      apiKey: SUBSCRIPTION_TOKEN,
      providerSpecificData: { baseUrl: ANTHROPIC, prefix: "lab" },
    };
  };

  beforeEach(() => {
    logged.length = 0;
    vi.stubGlobal("fetch", service);
    for (const method of ["debug", "log", "info", "warn", "error"]) {
      vi.spyOn(console, method).mockImplementation((...entries) => logged.push(entries));
    }
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it.each([
    [PROVIDER, 401],
    ["openai-compatible-lab", 403],
  ])("logs one line without the key when %s refuses with %i", async (provider, status) => {
    saveConnection(provider);
    service.mockImplementation(async (_url, { headers }) =>
      Response.json({ error: `refused ${inspect(headers)}` }, { status }),
    );

    const reply = await requestAllModels();
    const answer = await reply.text();

    expect(reply.status).toBe(200);
    expect(answer).toContain('"openai/gpt-5"');
    expect(answer).not.toMatch(/refused|"lab/);
    expect(logged).toEqual([[`${provider} refused its model list with status ${status}`]]);
  });
});
