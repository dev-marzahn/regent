import { inspect } from "node:util";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

const NODES = vi.hoisted(() => {
  const baseUrl = "https://lab.example/v1";
  return {
    "openai-compatible-lab": { baseUrl },
    "openai-compatible-encrypted": { baseUrl, encryptionPublicKey: `${"A".repeat(42)}E` },
    "anthropic-compatible-lab": { baseUrl },
    "custom-embedding-lab": { baseUrl },
  };
});
vi.mock("@/models", () => ({ getProviderNodeById: async (id) => NODES[id] ?? null }));
vi.mock("../../open-sse/utils/proxyFetch.js", () => ({
  proxyAwareFetch: (...args) => globalThis.fetch(...args),
}));
vi.mock("undici", async (importOriginal) => ({
  ...(await importOriginal()),
  fetch: (...args) => globalThis.fetch(...args),
}));

import { POST } from "@/app/api/providers/validate/route.js";
import { AI_PROVIDERS } from "@/shared/constants/providers";

const PROVIDERS = [...Object.keys(AI_PROVIDERS), ...Object.keys(NODES)];
const ACCEPTED_WITHOUT_A_CHECK = new Set([
  "aws-polly",
  "coqui",
  "edge-tts",
  "google-tts",
  "local-device",
  "mimo-free",
  "mmf",
  "opencode",
  "playht",
  "searxng",
  "topaz",
  "tortoise",
]);
const CHECKED_PROVIDERS = PROVIDERS.filter((id) => !ACCEPTED_WITHOUT_A_CHECK.has(id));

let service;

beforeEach(() => {
  service = (received) =>
    Response.json({ message: `account_blocked for ${received}` }, { status: 401 });
  vi.stubGlobal("fetch", async (url, init) => {
    const request = new Request(url, init);
    const body = await request.text();
    return service(`${decodeURIComponent(request.url)} ${inspect([...request.headers])} ${body}`);
  });
});
afterEach(() => vi.unstubAllGlobals());

const post = (body) =>
  POST(new Request("http://localhost/api/providers/validate", { method: "POST", body }));

async function checkKey(provider, apiKey) {
  const providerSpecificData = {
    azureEndpoint: "https://lab.example",
    accountId: "lab",
    accessKeyId: "lab-access-key-id",
    region: "us-east-1",
  };
  const reply = await post(JSON.stringify({ provider, apiKey, providerSpecificData }));
  return { status: reply.status, ...(await reply.json()) };
}

describe.each([
  ["inside", "invented-first\ninvented-second"],
  ["before and inside", "\ninvented-first\ninvented-second"],
])("a key with a line break %s", (_, key) => {
  it.each(CHECKED_PROVIDERS)("%s: the check fails without showing it", async (provider) => {
    const answer = await checkKey(provider, key);

    expect(answer.valid).not.toBe(true);
    expect(answer.error).toEqual(expect.any(String));
    expect(inspect(answer)).not.toContain("invented-");
  });

  it("still says what went wrong", async () => {
    const { status, error } = await checkKey("openai", key);

    expect(status).toBe(200);
    expect(error).toContain("[REDACTED]");
    expect(error).toContain("invalid header value");
  });
});

describe("the key check", () => {
  it.each([
    "openai",
    "anthropic",
    "gemini",
    "openai-compatible-lab",
    "anthropic-compatible-lab",
    "custom-embedding-lab",
  ])("%s: passes a key pasted with a line break after it", async (provider) => {
    service = (received) =>
      received.includes("invented-key")
        ? Response.json({ type: "message", content: [] })
        : new Response(null, { status: 401 });

    expect(await checkKey(provider, "invented-key\n")).toMatchObject({ status: 200, valid: true });
  });

  it("hides a key the service repeats and keeps its reason", async () => {
    service = () => Response.json({ message: "account_blocked for invented-key" }, { status: 403 });

    expect(await checkKey("bedrock", "invented-key")).toEqual({
      status: 200,
      valid: false,
      error: "AWS rejected the credentials (HTTP 403): account_blocked for [REDACTED]",
    });
  });

  it("passes on a message without the key unchanged", async () => {
    service = () => {
      throw new Error("getaddrinfo ENOTFOUND api.openai.com");
    };

    expect(await checkKey("openai", "invented-key")).toEqual({
      status: 200,
      valid: false,
      error: "getaddrinfo ENOTFOUND api.openai.com",
    });
  });

  it.each([
    ["openai", "", 400, "Provider and API key required"],
    ["claude", "invented-key", 400, "Provider validation not supported"],
    ["openai-compatible-gone", "invented-key", 404, "OpenAI Compatible node not found"],
  ])("%s with the key %j: keeps the status %i", async (provider, key, status, error) => {
    expect(await checkKey(provider, key)).toEqual({ status, error });
  });

  it("answers a body that isn't JSON with the status 500", async () => {
    vi.spyOn(console, "log").mockImplementation(() => {});

    const reply = await post("{");

    expect(reply.status).toBe(500);
    expect(await reply.json()).toEqual({ error: "Validation failed" });
  });
});
