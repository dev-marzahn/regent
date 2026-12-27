import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";

const mocks = vi.hoisted(() => ({
  get: vi.fn(),
  mark: vi.fn(async () => ({ shouldFallback: true })),
  clear: vi.fn(),
  decode: vi.fn(),
}));

vi.mock("@/sse/services/auth.js", () => ({
  extractApiKey: () => null,
  isValidApiKey: vi.fn(async () => true),
  getProviderCredentials: mocks.get,
  clearAccountError: mocks.clear,
  markAccountUnavailable: mocks.mark,
}));
vi.mock("@/lib/localDb", () => ({
  getSettings: async () => ({}),
  getCustomModels: async () => [
    { type: "stt", providerAlias: "gemini", id: "live-fixture", transport: "gemini-live" },
  ],
}));
vi.mock("@/sse/services/model.js", () => ({
  getModelInfo: async () => ({ provider: "gemini", model: "live-fixture" }),
}));
vi.mock("@/sse/services/keyAccess.js", () => ({
  getKeyAccessContext: async () => ({}),
  enforceKeyAccessResolved: async () => null,
}));
vi.mock("@/sse/services/budget.js", () => ({ enforceBudget: async () => null }));
vi.mock("@/lib/usageDb.js", async () =>
  (await import("./helpers/requestBackgroundWork.js")).usageDbWithoutStorage(),
);
vi.mock("@/lib/db/repos/apiKeysRepo.js", () => ({ getApiKeyByKey: async () => null }));
vi.mock("open-sse/handlers/codexSttAudio.js", async (importOriginal) => ({
  ...(await importOriginal()),
  decodePcmAudio: mocks.decode,
}));

const { handleStt } = await import("@/sse/handlers/stt.js");

const account = (id) => ({
  authType: "apikey",
  apiKey: `key-${id}`,
  connectionId: id,
  connectionName: id,
  providerSpecificData: {},
});

function request(file = new File(["not pcm"], "clip.mp3", { type: "audio/mpeg" })) {
  const form = new FormData();
  form.set("model", "gemini/live-fixture");
  form.set("file", file);
  return new Request("http://localhost/v1/audio/transcriptions", { method: "POST", body: form });
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubGlobal("WebSocket", class {});
  const accounts = [account("acct-1"), account("acct-2")];
  mocks.get.mockImplementation(
    async (_provider, exclude) => accounts.find((a) => !exclude.has(a.connectionId)) || null,
  );
});

afterEach(() => {
  vi.unstubAllGlobals();
});

it("hands a missing-ffmpeg refusal back without cooling down the account", async () => {
  mocks.decode.mockRejectedValue(
    Object.assign(new Error("ffmpeg is required for transcription"), { status: 503 }),
  );

  const response = await handleStt(request());

  expect(response.status).toBe(503);
  expect(mocks.mark).not.toHaveBeenCalled();
  expect(mocks.get).toHaveBeenCalledTimes(1);
});

it("hands unreadable audio back without cooling down the account", async () => {
  mocks.decode.mockRejectedValue(
    Object.assign(new Error("Invalid or unsupported audio"), { status: 400 }),
  );

  const response = await handleStt(request());

  expect(response.status).toBe(400);
  expect(mocks.mark).not.toHaveBeenCalled();
});

it("hands an invalid raw PCM length back without cooling down the account", async () => {
  const oddPcm = new File([new Uint8Array(3)], "clip.pcm", { type: "audio/pcm;rate=16000" });

  const response = await handleStt(request(oddPcm));

  expect(response.status).toBe(400);
  expect(mocks.mark).not.toHaveBeenCalled();
});
