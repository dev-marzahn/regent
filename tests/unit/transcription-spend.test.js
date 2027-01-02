import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from "vite-plus/test";
import { openIsolatedDb } from "./helpers/libSharedDb.js";

vi.mock("@/lib/notify/index.js", () => ({ notify: async () => ({ ok: true }) }));

const WAIT_FOR_ROW = { interval: 1, timeout: 1500 };
const PER_MILLION = 1_000_000;
const upstream = vi.fn();

let store;
let budgets;
let setBudget;
let transcriptions;
let clientKey;

beforeAll(async () => {
  store = await openIsolatedDb("regent-transcription-spend-");
  budgets = await import("@/lib/budgets/index.js");
  ({ setBudget } = await import("@/lib/db/repos/budgetsRepo.js"));
  transcriptions = await import("@/app/api/v1/audio/transcriptions/route.js");
  clientKey = await store.db.createApiKey("acme", "machine-fixture");
  for (const provider of ["openrouter", "openai", "gemini", "deepgram"]) {
    await store.db.createProviderConnection({
      provider,
      authType: "apikey",
      name: provider,
      apiKey: `${provider}-test`,
    });
  }
});

afterAll(() => store.close());

beforeEach(() => {
  store.adapter.run("DELETE FROM usageHistory");
  store.adapter.run("DELETE FROM budgets");
  budgets.invalidateBudgetCache({ counters: true });
  upstream.mockReset();
  vi.stubGlobal("fetch", upstream);
});

afterEach(() => vi.unstubAllGlobals());

function answerWith(body) {
  upstream.mockImplementation(async () => Response.json(body));
}

function transcribe(model) {
  const body = new FormData();
  body.append("model", model);
  body.append("file", new File([new Uint8Array([1, 2, 3])], "speech.wav", { type: "audio/wav" }));
  return transcriptions.POST(
    new Request("http://router.test/v1/audio/transcriptions", {
      method: "POST",
      headers: { Authorization: `Bearer ${clientKey.key}` },
      body,
    }),
  );
}

async function storedUsage() {
  const row = await vi.waitFor(() => {
    const [stored] = store.adapter.all("SELECT * FROM usageHistory");
    expect(stored).toBeDefined();
    return stored;
  }, WAIT_FOR_ROW);
  return { ...row, tokens: JSON.parse(row.tokens) };
}

async function limitSpend(scope, spendLimit) {
  const { value } = budgets.validateBudget(
    { period: "day", spendLimit, hardStop: true },
    { isKey: scope !== budgets.GLOBAL_SCOPE },
  );
  await setBudget(scope, value);
  budgets.invalidateBudgetCache({ counters: true });
}

it("stores the price and the seconds OpenRouter reports, and keeps the price from the client", async () => {
  answerWith({ text: "Hello.", usage: { seconds: 1.5, cost: 0.000125, is_byok: false } });

  const response = await transcribe("openrouter/deepgram/nova-3");

  expect(await response.json()).toEqual({ text: "Hello.", usage: { seconds: 1.5 } });
  expect(await storedUsage()).toMatchObject({
    provider: "openrouter",
    model: "deepgram/nova-3",
    cost: 0.000125,
    charge: 0.000125,
    tokens: { seconds: 1.5, prompt_tokens: 0, completion_tokens: 0 },
  });
});

it("stores the tokens OpenRouter reports, and adds what the user's own key paid", async () => {
  answerWith({
    text: "Hello.",
    usage: {
      input_tokens: 83,
      output_tokens: 30,
      total_tokens: 113,
      cost: 0.001,
      is_byok: true,
      cost_details: { upstream_inference_cost: 0.02 },
    },
  });

  const response = await transcribe("openrouter/openai/gpt-4o-transcribe");

  expect((await response.json()).usage).toEqual({
    input_tokens: 83,
    output_tokens: 30,
    total_tokens: 113,
  });
  const row = await storedUsage();
  expect(row).toMatchObject({ promptTokens: 83, completionTokens: 30 });
  expect(row.cost).toBeCloseTo(0.021, 10);
});

it.each([
  ["the key's", () => budgets.keyScope(clientKey.id)],
  ["the global", () => budgets.GLOBAL_SCOPE],
])("refuses the next transcription once %s spend budget is used up", async (_whose, scope) => {
  await limitSpend(scope(), 0.0001);
  answerWith({ text: "Hello.", usage: { seconds: 1.5, cost: 0.000125 } });

  expect((await transcribe("openrouter/deepgram/nova-3")).status).toBe(200);
  await storedUsage();
  budgets.invalidateBudgetCache({ counters: true });

  expect((await transcribe("openrouter/deepgram/nova-3")).status).toBe(429);
  expect(upstream).toHaveBeenCalledTimes(1);
});

it.each([
  ["gpt-4o-transcribe", 90 * 6 + 10 * 2.5 + 20 * 10],
  ["gpt-4o-mini-transcribe", 90 * 3 + 10 * 1.25 + 20 * 5],
])("prices the audio, the prompt and the transcript of OpenAI's %s", async (model, dollars) => {
  const usage = {
    type: "tokens",
    input_tokens: 100,
    input_token_details: { text_tokens: 10, audio_tokens: 90 },
    output_tokens: 20,
    total_tokens: 120,
  };
  answerWith({ text: "Hello.", usage });

  const response = await transcribe(`openai/${model}`);

  expect(await response.json()).toEqual({ text: "Hello.", usage });
  const row = await storedUsage();
  expect(row).toMatchObject({ promptTokens: 100, completionTokens: 20 });
  expect(row.cost).toBeCloseTo(dollars / PER_MILLION, 12);
});

it("prices the audio and the prompt Gemini reports", async () => {
  answerWith({
    candidates: [{ content: { parts: [{ text: "Hello." }] } }],
    usageMetadata: {
      promptTokenCount: 100,
      candidatesTokenCount: 20,
      promptTokensDetails: [
        { modality: "TEXT", tokenCount: 10 },
        { modality: "AUDIO", tokenCount: 90 },
      ],
    },
  });

  const response = await transcribe("gemini/gemini-2.5-flash-lite");

  expect(await response.json()).toEqual({ text: "Hello." });
  const row = await storedUsage();
  expect(row).toMatchObject({ promptTokens: 100, completionTokens: 20 });
  expect(row.cost).toBeCloseTo((90 * 0.3 + 10 * 0.15 + 20 * 1.25) / PER_MILLION, 12);
});

it("stores the seconds of a transcription whose price isn't known", async () => {
  answerWith({ text: "Hello.", usage: { type: "duration", seconds: 27 } });

  await transcribe("openai/whisper-1");

  expect(await storedUsage()).toMatchObject({ cost: 0, tokens: { seconds: 27 } });
});

it.each([
  ["openrouter/deepgram/nova-3", { text: "Hello." }],
  ["openrouter/deepgram/nova-3", { text: "Hello.", usage: null }],
  ["openrouter/deepgram/nova-3", { text: "Hello.", usage: { seconds: "1.5", cost: "free" } }],
  ["gemini/gemini-2.5-flash", { candidates: [{ content: { parts: [{ text: "Hello." }] } }] }],
  ["deepgram/nova-3", { results: { channels: [{ alternatives: [{ transcript: "Hello." }] }] } }],
])("still answers and stores the request when %s reports no usage in %j", async (model, body) => {
  answerWith(body);

  const response = await transcribe(model);

  expect(response.status).toBe(200);
  expect((await response.json()).text).toBe("Hello.");
  const row = await storedUsage();
  expect(row).toMatchObject({ cost: 0, promptTokens: 0, completionTokens: 0 });
  expect(row.tokens).not.toHaveProperty("seconds");
});
