import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import { AI_PROVIDERS } from "@/shared/constants/providers.js";

const PROVIDER_KEY = "provider-key-without-a-known-prefix";
const GATEWAY_KEY = "gateway-key-of-the-dashboard";

const fx = vi.hoisted(() => ({ upstream: async () => {}, connections: [], cooledDown: [] }));

vi.mock("@/lib/localDb", () => ({
  getApiKeys: async () => [{ key: "gateway-key-of-the-dashboard", isActive: true }],
  getSettings: async () => ({ requireApiKey: false }),
  getModelAliases: async () => ({}),
  getComboByName: async () => null,
  getCombos: async () => [],
  getProviderNodes: async () => [],
  getProviderConnections: async () => fx.connections,
  getCustomModels: async () => [],
}));
vi.mock("@/lib/disabledModelsDb", () => ({ getDisabledModels: async () => ({}) }));
vi.mock("@/lib/db/repos/combosRepo.js", () => ({ getCombos: async () => [] }));
vi.mock("@/lib/db/repos/apiKeysRepo.js", () => ({ getApiKeyByKey: async () => null }));
vi.mock("@/shared/utils/machineId", () => ({ getConsistentMachineId: async () => "cli-token" }));
vi.mock("open-sse/utils/proxyFetch.js", async (importOriginal) => ({
  ...(await importOriginal()),
  proxyAwareFetch: (url, init) => fx.upstream(url, init),
}));
vi.mock("@/sse/services/auth.js", async (importOriginal) => ({
  extractApiKey: (await importOriginal()).extractApiKey,
  isValidApiKey: async () => true,
  getProviderCredentials: async (provider) => ({
    provider,
    apiKey: `${provider === "playht" ? "playht-user:" : ""}provider-key-without-a-known-prefix`,
    connectionId: provider,
    connectionName: provider,
  }),
  markAccountUnavailable: async (_connectionId, status, error) => {
    fx.cooledDown.push([status, error]);
    return { shouldFallback: false };
  },
  clearAccountError: async () => {},
}));

const { POST: postSpeech } = await import("@/app/api/v1/audio/speech/route.js");
const { POST: testModel } = await import("@/app/api/models/test/route.js");

const AUDIO = "ID3".padEnd(2048, "\u0007");
const audioAnswer = () => new Response(AUDIO, { headers: { "content-type": "audio/mpeg" } });

let gatewayRequests;
let printed;

beforeEach(() => {
  gatewayRequests = [];
  fx.cooledDown = [];
  fx.upstream = vi.fn(audioAnswer);
  printed = ["log", "warn", "error"].map((level) =>
    vi.spyOn(console, level).mockImplementation(() => {}),
  );
  vi.stubGlobal("fetch", async (url, init) => {
    const { hostname, pathname } = new URL(url);
    if (hostname !== "127.0.0.1") return fx.upstream(url, init);
    gatewayRequests.push([pathname, JSON.parse(init.body)]);
    return postSpeech(new Request(url, init));
  });
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

async function testSpeechModel(model) {
  const response = await testModel(
    new Request("http://localhost/api/models/test", {
      method: "POST",
      body: JSON.stringify({ model, kind: "tts" }),
    }),
  );
  return response.json();
}

const everythingShown = (answer) =>
  JSON.stringify([answer, fx.cooledDown, printed.flatMap((spy) => spy.mock.calls)]);

it("a speech model is asked for one word and passes when audio comes back", async () => {
  const answer = await testSpeechModel("openai/newspeech-9");

  expect(gatewayRequests).toEqual([
    ["/api/v1/audio/speech", { model: "openai/newspeech-9", input: "Hello" }],
  ]);
  expect(answer).toEqual({
    ok: true,
    error: null,
    status: 200,
    latencyMs: expect.any(Number),
  });
  expect(everythingShown(answer)).not.toMatch(new RegExp(`ID3|${PROVIDER_KEY}|${GATEWAY_KEY}`));
});

it.each([
  ["nvidia", ({ body }) => body.model],
  ["elevenlabs", ({ body }) => body.model_id],
  ["fish-audio", ({ headers }) => headers.model],
])("at %s a model that isn't added yet is itself what gets tested", async (provider, sentModel) => {
  expect((await testSpeechModel(`${provider}/newspeech-9`)).ok).toBe(true);
  const [, { headers, body }] = fx.upstream.mock.lastCall;
  expect(sentModel({ headers, body: JSON.parse(body) })).toBe("newspeech-9");
});

it("a provider error is shown with its status and message, without the key it repeats", async () => {
  fx.upstream = async () =>
    Response.json({ error: { message: `No access for ${PROVIDER_KEY}` } }, { status: 401 });

  const answer = await testSpeechModel("openai/newspeech-9");

  expect(answer).toMatchObject({
    ok: false,
    status: 401,
    error: "HTTP 401: No access for [REDACTED]",
  });
  expect(fx.cooledDown).toEqual([[401, "No access for [REDACTED]"]]);
  expect(everythingShown(answer)).not.toContain(PROVIDER_KEY);
});

const NO_KEY_AND_NO_MODEL = ["edge-tts", "google-tts", "local-device"];
const NO_SPEECH_ROUTE = ["aws-polly"];
const PROVIDERS = Object.values(AI_PROVIDERS)
  .filter((provider) => provider.serviceKinds?.includes("tts"))
  .map((provider) => provider.id)
  .filter((id) => ![...NO_KEY_AND_NO_MODEL, ...NO_SPEECH_ROUTE].includes(id));

const repeatCredentials = (url, { headers }) => [url, ...Object.values(headers)].join(" ");

describe.each(PROVIDERS)("at %s", (provider) => {
  it("a refusal keeps its status and never shows the key it repeats", async () => {
    fx.upstream = async (...request) =>
      new Response(`No access for ${repeatCredentials(...request)}`, { status: 403 });

    const answer = await testSpeechModel(`${provider}/newspeech-9`);

    expect(answer).toMatchObject({ ok: false, status: 403 });
    expect(everythingShown(answer)).not.toContain(PROVIDER_KEY);
  });

  it.each([
    ["plain text", (message) => message.repeat(40)],
    ["JSON", (message) => JSON.stringify({ error: { message } })],
  ])("an error in %s with status 200 is no pass", async (_case, written) => {
    fx.upstream = async (...request) =>
      new Response(written(`Unknown model for ${repeatCredentials(...request)}. `), {
        headers: { "content-type": "audio/mpeg" },
      });

    const answer = await testSpeechModel(`${provider}/newspeech-9`);

    expect(answer).toMatchObject({ ok: false, status: 502 });
    expect(everythingShown(answer)).not.toContain(PROVIDER_KEY);
  });
});

const NO_AUDIO = "HTTP 502: Provider returned no audio";

describe.each(["openai", "openrouter", "nvidia"])("instead of audio, %s answers", (provider) => {
  it.each([
    ["nothing", "", NO_AUDIO],
    ["a web page", "<html>Sign in</html>", NO_AUDIO],
    ["a short text", "Unknown model newspeech-9", `${NO_AUDIO}: Unknown model newspeech-9`],
    [
      "a JSON error",
      JSON.stringify({ error: { message: "Unknown model" } }),
      `${NO_AUDIO}: Unknown model`,
    ],
  ])("%s, and the test says so", async (_case, body, error) => {
    fx.upstream = async () => new Response(body);
    expect(await testSpeechModel(`${provider}/newspeech-9`)).toMatchObject({ ok: false, error });
  });
});

it("audio that starts with a few readable bytes in a chunk of their own still passes", async () => {
  fx.upstream = async () =>
    new Response(
      new ReadableStream({
        start(controller) {
          controller.enqueue(new TextEncoder().encode("ID3"));
          controller.enqueue(new Uint8Array(2048));
          controller.close();
        },
      }),
    );
  expect((await testSpeechModel("openrouter/newspeech-9")).ok).toBe(true);
});

describe("an id nobody added, sent to Gemini", () => {
  const ESCAPING_ID = "gemini/../tunedModels/private";
  const audio = { inlineData: { data: Buffer.from(AUDIO).toString("base64") } };
  const requestedPath = () => new URL(fx.upstream.mock.lastCall[0]).pathname;

  beforeEach(() => {
    fx.upstream = vi.fn(async () =>
      Response.json({ candidates: [{ content: { parts: [audio] } }] }),
    );
  });

  it.each([
    ["no CLI token", {}],
    ["a wrong CLI token", { "x-9r-cli-token": "guessed" }],
  ])("is read as a voice when a client sends the test header with %s", async (_case, headers) => {
    await postSpeech(
      new Request("http://localhost/v1/audio/speech", {
        method: "POST",
        headers: { "x-regent-model-test": "1", ...headers },
        body: JSON.stringify({ model: ESCAPING_ID, input: "Hello" }),
      }),
    );
    expect(requestedPath()).toMatch(/\/models\/gemini-[^/]+:generateContent$/);
  });

  it("stays below the models path in a model test", async () => {
    await testSpeechModel(ESCAPING_ID);
    expect(requestedPath()).toMatch(/\/models\/\.\.%2FtunedModels%2Fprivate:generateContent$/);
  });
});
