import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import { openIsolatedDb } from "./helpers/libSharedDb.js";

vi.mock("@/sse/handlers/chat.js", () => ({ handleChat: vi.fn() }));

const isolatedDb = await openIsolatedDb("regent-gemini-speech-");
const { db } = isolatedDb;
afterAll(() => isolatedDb.close());
await db.updateSettings({ requireApiKey: false });

const { POST } = await import("../../src/app/api/v1beta/models/[...path]/route.js");
const { getProviderCredentials } = await import("../../src/sse/services/auth.js");

const MODEL = "gemini-3.1-flash-tts-preview";
const API_KEY = { kind: "API key", secret: "sk-invented", field: "apiKey" };
const ACCESS_TOKEN = {
  kind: "access token",
  secret: "invented-oauth-token",
  field: "accessToken",
};
const providerFetch = vi.fn();

function askForSpeech(action = "generateContent") {
  const request = new Request(`https://router.test/v1beta/models/${MODEL}:${action}`, {
    method: "POST",
    body: JSON.stringify({
      contents: [{ parts: [{ text: "Say hi" }] }],
      generationConfig: { responseModalities: ["AUDIO"] },
    }),
  });
  return POST(request, { params: Promise.resolve({ path: [`${MODEL}:${action}`] }) });
}

const printed = () => [console.log, console.warn, console.error].flatMap(({ mock }) => mock.calls);
const storedAccounts = () => db.getProviderConnections({ provider: "gemini" });
const audio = (data) => ({ candidates: [{ content: { parts: [{ inlineData: { data } }] } }] });
const replyInTinyChunks = (text) =>
  new Response(ReadableStream.from([...Buffer.from(text)].map((byte) => Uint8Array.of(byte))), {
    headers: { "content-type": "text/event-stream" },
  });

beforeEach(() => {
  providerFetch.mockReset();
  vi.stubGlobal("fetch", providerFetch);
  for (const method of ["log", "warn", "error"])
    vi.spyOn(console, method).mockImplementation(() => {});
});

afterEach(async () => {
  for (const { id } of await storedAccounts()) await db.deleteProviderConnection(id);
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const addAccountWith = ({ secret, field }) =>
  db.createProviderConnection({
    provider: "gemini",
    name: "demo",
    authType: field === "apiKey" ? "apikey" : "oauth",
    [field]: secret,
  });

describe.each([API_KEY, ACCESS_TOKEN])("an error that repeats the account's $kind", (account) => {
  const { secret } = account;
  const addAccount = () => addAccountWith(account);

  async function expectKeptWithoutSecret(lastError) {
    const [account] = await storedAccounts();
    expect(account.lastError).toBe(lastError);
    expect(JSON.stringify(printed())).not.toContain(secret);
  }

  it("reaches the client and is stored without it when Gemini refuses the request", async () => {
    await addAccount();
    const errorWith = (value) =>
      JSON.stringify({ error: { code: 429, message: `bad ${value}`, key: "per_minute" } });
    providerFetch.mockResolvedValue(new Response(errorWith(secret), { status: 429 }));
    const response = await askForSpeech();

    expect(response.status).toBe(429);
    expect((await response.json()).error.message).toBe(errorWith("[REDACTED]"));
    await expectKeptWithoutSecret(errorWith("[REDACTED]"));
  });

  it("reaches the client without it when no other account may be tried", async () => {
    await addAccount();
    const refusal = (value) => ({ error: { code: 400, message: `odd ${value}` } });
    providerFetch.mockResolvedValue(Response.json(refusal(secret), { status: 400 }));
    const response = await askForSpeech();

    expect(response.status).toBe(400);
    expect(await response.json()).toEqual(refusal("[REDACTED]"));
  });

  it("reaches the client and is stored without it when the connection fails", async () => {
    await addAccount();
    providerFetch.mockRejectedValue(new TypeError(`invalid header value ${secret}`));
    const response = await askForSpeech();
    const message = "invalid header value [REDACTED] (TypeError)";

    expect(response.status).toBe(502);
    expect((await response.json()).error.message).toBe(message);
    await expectKeptWithoutSecret(message);
  });

  it("reaches the client without it inside a reply with status 200, wherever it is cut", async () => {
    await addAccount();
    const errorWith = (value) =>
      `data: ${JSON.stringify(audio("AAAA"))}\n\ndata: {"error":{"message":"bad ${value}"}}\n\n`;
    providerFetch.mockResolvedValue(replyInTinyChunks(errorWith(secret)));
    const response = await askForSpeech("streamGenerateContent");

    expect(await response.text()).toBe(errorWith("[REDACTED]"));
  });

  it.each([
    ["whole", (stored) => stored],
    ["cut short", (stored) => stored.slice(0, -2)],
  ])("reaches the client without it when an older Regent stored it %s", async (_, asStored) => {
    const { id } = await addAccount();
    await db.updateProviderConnection(id, {
      lastError: asStored(`bad ${secret}`),
      errorCode: 429,
      [`modelLock_${MODEL}`]: new Date(Date.now() + 60_000).toISOString(),
    });
    const response = await askForSpeech();

    expect(response.status).toBe(429);
    expect((await response.json()).error.message).toBe("bad [REDACTED]");
    expect(providerFetch).not.toHaveBeenCalled();
    expect(JSON.stringify(printed())).not.toContain(secret.slice(0, -2));
    expect(JSON.stringify(console.warn.mock.calls)).toContain("lastError=bad [REDACTED]");
  });

  it("is handed out without it with the credentials of an account that works again", async () => {
    const { id } = await addAccount();
    await db.updateProviderConnection(id, { lastError: `bad ${secret}` });

    const credentials = await getProviderCredentials("gemini");
    expect(credentials.lastError).toBe("bad [REDACTED]");
    expect((await storedAccounts())[0].lastError).toBe(`bad ${secret}`);
  });
});

describe("speech", () => {
  it("reaches the client byte for byte, before its line ends", async () => {
    await addAccountWith(API_KEY);
    let gemini;
    const body = new ReadableStream({ start: (controller) => (gemini = controller) });
    providerFetch.mockResolvedValue(new Response(body));
    const start = Buffer.from('data: {"text":"Bearer abcdef123456 grüße","data":"UklGR');
    const end = Buffer.from([0xff, 0x00, ...Buffer.from('s"}\n\nsk-in')]);

    const reader = (await askForSpeech()).body.getReader();
    gemini.enqueue(start);
    expect(Buffer.from((await reader.read()).value)).toEqual(start);

    gemini.enqueue(end);
    gemini.close();
    const rest = [];
    for (let read = await reader.read(); !read.done; read = await reader.read())
      rest.push(read.value);
    expect(Buffer.concat(rest)).toEqual(end);
  });
});
