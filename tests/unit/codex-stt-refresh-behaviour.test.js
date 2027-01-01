import { beforeEach, describe, expect, it, vi } from "vite-plus/test";
import * as fc from "fast-check";
import { EventEmitter } from "node:events";
import { Readable } from "node:stream";

const mocks = vi.hoisted(() => ({
  update: vi.fn(),
  latest: vi.fn(),
  fetch: vi.fn(),
  refresh: vi.fn(),
  httpsRequest: vi.fn(),
}));

vi.mock("node:https", () => ({ default: { request: mocks.httpsRequest } }));

const credentials = {
  connectionId: "offline-connection",
  authType: "oauth",
  accessToken: "offline-old-token",
  refreshToken: "offline-refresh",
  expiresAt: "2000-01-01T00:00:00.000Z",
  providerSpecificData: { workspaceId: "workspace", customMetadata: "preserve-me" },
};

vi.mock("@/lib/localDb", () => ({
  getSettings: async () => ({ requireApiKey: true }),
  getProviderConnectionById: mocks.latest,
  updateProviderConnection: mocks.update,
}));
vi.mock("@/lib/localDb.js", () => ({
  getSettings: async () => ({ requireApiKey: true }),
  getProviderConnectionById: mocks.latest,
  updateProviderConnection: mocks.update,
}));
vi.mock("@/sse/services/auth.js", () => ({
  extractApiKey: () => "offline-key",
  isValidApiKey: async () => true,
  getProviderCredentials: async () => credentials,
  clearAccountError: async () => {},
  markAccountUnavailable: async () => ({ shouldFallback: false }),
}));
vi.mock("open-sse/utils/proxyFetch.js", () => ({
  proxyAwareFetch: (url, options) => options.directFetch(url, options),
}));
vi.mock("open-sse/handlers/codexSttAudio.js", async (importOriginal) => ({
  ...(await importOriginal()),
  convertAudio: async () => new Blob(["converted audio"]),
}));
vi.mock("@/sse/services/model.js", () => ({
  getModelInfo: async () => ({ provider: "codex", model: "transcribe" }),
}));
vi.mock("@/sse/services/keyAccess.js", () => ({
  getKeyAccessContext: async () => ({}),
  enforceKeyAccessResolved: async () => null,
}));
vi.mock("@/lib/network/connectionProxy.js", () => ({
  resolveConnectionProxyConfig: async () => ({}),
}));
vi.mock("open-sse/services/oauthCredentialManager.js", () => ({
  shouldRefreshCredentials: () => true,
  refreshProviderCredentials: mocks.refresh,
}));
vi.mock("@/lib/usageDb.js", async () =>
  (await import("./helpers/requestBackgroundWork.js")).usageDbWithoutStorage(),
);

const { POST } = await import("../../src/app/api/v1/audio/transcriptions/route.js");
const { transcribeCodex } = await import("../../open-sse/handlers/codexStt.js");

function wavBlob() {
  const pcm = Buffer.alloc(44 + 4800);
  pcm.write("RIFF");
  pcm.writeUInt32LE(pcm.length - 8, 4);
  pcm.write("WAVEfmt ", 8);
  pcm.writeUInt32LE(16, 16);
  pcm.writeUInt16LE(1, 20);
  pcm.writeUInt16LE(1, 22);
  pcm.writeUInt32LE(24000, 24);
  pcm.writeUInt32LE(48000, 28);
  pcm.writeUInt16LE(2, 32);
  pcm.writeUInt16LE(16, 34);
  pcm.write("data", 36);
  pcm.writeUInt32LE(4800, 40);
  return new Blob([pcm], { type: "audio/wav" });
}

function formData() {
  const form = new FormData();
  form.set("model", "cx/transcribe");
  form.set("file", wavBlob(), "input.wav");
  return form;
}

function request() {
  return new Request("http://localhost/v1/audio/transcriptions", {
    method: "POST",
    body: formData(),
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.latest.mockResolvedValue(null);
  mocks.update.mockResolvedValue({ id: credentials.connectionId });
  mocks.refresh.mockResolvedValue({
    accessToken: "offline-refreshed-token",
    refreshToken: "offline-rotated-refresh",
    expiresIn: 3600,
    providerSpecificData: { chatgptAccountId: "account" },
    lastRefreshAt: new Date().toISOString(),
  });
  mocks.fetch.mockImplementation(async () => Response.json({ text: "persisted" }));
  mocks.httpsRequest.mockImplementation((_url, options, callback) => {
    const req = new EventEmitter();
    req.end = (body) => {
      const response = Readable.from([Buffer.from(JSON.stringify({ text: "persisted" }))]);
      response.headers = { "content-type": "application/json" };
      response.statusCode = 200;
      response.statusMessage = "OK";
      callback(response);
      req.options = options;
      req.body = body;
    };
    return req;
  });
});

describe("Codex STT with an expired OAuth account", () => {
  it("uses the real persisted refresh service before sending expired-account OAuth audio", async () => {
    const response = await POST(request());
    expect(response.status).toBe(200);
    expect(mocks.update).toHaveBeenCalledWith(
      "offline-connection",
      expect.objectContaining({
        accessToken: "offline-refreshed-token",
        refreshToken: "offline-rotated-refresh",
        providerSpecificData: {
          workspaceId: "workspace",
          customMetadata: "preserve-me",
          chatgptAccountId: "account",
        },
      }),
    );
    expect(mocks.httpsRequest.mock.calls[0][1].headers.Authorization).toBe(
      "Bearer offline-refreshed-token",
    );
    expect(mocks.httpsRequest.mock.calls[0][1].headers["ChatGPT-Account-Id"]).toBe("workspace");
    expect(mocks.update.mock.invocationCallOrder[0]).toBeLessThan(
      mocks.httpsRequest.mock.invocationCallOrder[0],
    );
  });

  it("answers 401 without leaking the token when the refresh yields an unusable one", async () => {
    mocks.refresh.mockResolvedValue({ accessToken: "invalid\r\ncredential", expiresIn: 3600 });
    const response = await POST(request());
    expect(response.status).toBe(401);
    expect(await response.text()).not.toContain("credential");
    expect(mocks.httpsRequest).not.toHaveBeenCalled();
  });
});

describe("transcribeCodex credential validation", () => {
  const oauth = (overrides = {}) => ({ ...credentials, ...overrides });

  it("rejects any access token holding a character outside printable ASCII before contacting upstream", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.stringMatching(/^[\x21-\x7e]{0,12}$/),
        fc.constantFrom("\r", "\n", " ", "\t", "é", "\u0000"),
        fc.stringMatching(/^[\x21-\x7e]{0,12}$/),
        async (head, bad, tail) => {
          const accessToken = `tok_${head}${bad}${tail}`;
          const result = await transcribeCodex({
            formData: formData(),
            credentials: oauth({ accessToken }),
          });
          expect(result.success).toBe(false);
          expect(result.status).toBe(401);
          expect(result.error).not.toContain(accessToken);
        },
      ),
    );
    expect(mocks.httpsRequest).not.toHaveBeenCalled();
  });

  it.each([
    { name: "a missing access token", credentials: oauth({ accessToken: undefined }) },
    { name: "an empty access token", credentials: oauth({ accessToken: "" }) },
    { name: "a non-oauth account", credentials: oauth({ authType: "apikey" }) },
    {
      name: "a workspace id with a line break",
      credentials: oauth({ providerSpecificData: { workspaceId: "ws\r\nx" } }),
    },
    { name: "no account id", credentials: oauth({ providerSpecificData: {} }) },
  ])("rejects $name with 401", async ({ credentials: bad }) => {
    const result = await transcribeCodex({ formData: formData(), credentials: bad });
    expect(result.success).toBe(false);
    expect(result.status).toBe(401);
    expect(mocks.httpsRequest).not.toHaveBeenCalled();
  });

  it("accepts a clean OAuth account and returns the transcript", async () => {
    const result = await transcribeCodex({
      formData: formData(),
      credentials: oauth({ accessToken: "clean-token" }),
    });
    expect(result.success).toBe(true);
    await expect(result.response.json()).resolves.toEqual({ text: "persisted" });
    expect(mocks.httpsRequest.mock.calls[0][1].headers.Authorization).toBe("Bearer clean-token");
  });
});
