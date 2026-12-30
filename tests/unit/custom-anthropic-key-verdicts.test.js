import { once } from "node:events";
import fs from "node:fs";
import { createServer } from "node:http";
import os from "node:os";
import path from "node:path";
import { inspect } from "node:util";
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vite-plus/test";
import { startEncryptedEndpoint } from "./helpers/encryptedEndpoint.js";

const KEY = "invented-key-of-the-lab";
const MODEL = "claude-3-haiku-20240307";
const DEAD_PROXY = "http://proxy-user:proxy-password@127.0.0.1:1";
const LOG_METHODS = ["debug", "log", "info", "warn", "error"];

const folder = fs.mkdtempSync(path.join(os.tmpdir(), "regent-key-verdicts-"));
const received = [];
const logged = [];
let service, origin, encrypted, db, checkKey, testConnection, getExecutor;
let answer;

beforeAll(async () => {
  vi.stubEnv("DATA_DIR", folder);
  delete global._dbAdapter;
  vi.resetModules();
  db = await import("@/lib/db/index.js");
  ({ POST: checkKey } = await import("@/app/api/providers/validate/route.js"));
  ({ POST: testConnection } = await import("@/app/api/providers/[id]/test/route.js"));
  ({ getExecutor } = await import("open-sse/executors/index.js"));
  encrypted = await startEncryptedEndpoint();
  service = createServer((request, response) => {
    received.push({ path: request.url, headers: request.headers });
    request.resume();
    answer(request, response);
  });
  await once(service.listen(0, "127.0.0.1"), "listening");
  origin = `http://127.0.0.1:${service.address().port}`;
});

afterAll(() => {
  encrypted.stop();
  service.close();
  service.closeAllConnections();
  global._dbAdapter?.instance?.close?.();
  delete global._dbAdapter;
  vi.unstubAllEnvs();
  fs.rmSync(folder, { recursive: true, force: true });
});

beforeEach(() => {
  received.length = 0;
  logged.length = 0;
  encrypted.reset();
  answer = answering(200, MESSAGE);
  for (const method of LOG_METHODS) {
    vi.spyOn(console, method).mockImplementation((...entries) => logged.push(entries));
  }
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const answering =
  (status, body, contentType = "application/json") =>
  (_request, response) => {
    response.writeHead(status, { "content-type": contentType });
    response.end(typeof body === "string" ? body : JSON.stringify(body));
    return true;
  };
const anthropicError = (type, message) => ({ type: "error", error: { type, message } });
const MESSAGE = {
  type: "message",
  role: "assistant",
  content: [{ type: "text", text: "Hi" }],
  stop_reason: "max_tokens",
};
const STREAMED_MESSAGE = `event: message_start\ndata: ${JSON.stringify({ type: "message_start", message: MESSAGE })}\n\n`;

const SECRETS = [KEY, "url-password", "proxy-password", "own text"];
async function everythingShown(account, result) {
  const { lastError } = await db.getProviderConnectionById(account.id);
  return inspect([result, lastError, logged], { depth: null });
}

let accounts = 0;
async function saveAccount({ baseUrl, apiKey = KEY, ...details }) {
  const provider = `anthropic-compatible-lab-${++accounts}`;
  await db.createProviderNode({
    id: provider,
    type: "anthropic-compatible",
    name: "Lab",
    prefix: "lab",
    baseUrl,
    encryptionPublicKey: details.encryptionPublicKey,
  });
  return db.createProviderConnection({
    provider,
    authType: "apikey",
    name: "Lab",
    apiKey,
    providerSpecificData: { baseUrl, ...details },
  });
}

const post = (body) =>
  new Request("http://localhost/api", { method: "POST", body: JSON.stringify(body) });

async function runKeyCheck({ provider, apiKey }) {
  return (await checkKey(post({ provider, apiKey }))).json();
}

async function runConnectionTest({ id }) {
  const params = Promise.resolve({ id });
  return (await testConnection(post({}), { params })).json();
}

const CHECKS = [
  ["the key check", runKeyCheck],
  ["the connection test", runConnectionTest],
];

function callingBeforeTheSecondRead(body, call) {
  const reader = body.getReader();
  let hasReadTheStart = false;
  return new ReadableStream(
    {
      async pull(controller) {
        if (hasReadTheStart) call();
        const { value } = await reader.read();
        hasReadTheStart = true;
        controller.enqueue(value);
      },
    },
    { highWaterMark: 0 },
  );
}

function reachTheTimeLimitAfterTheStartOfTheReply() {
  const timeLimit = new AbortController();
  const reachTimeLimit = () =>
    timeLimit.abort(new DOMException("The time limit was reached.", "TimeoutError"));
  vi.spyOn(AbortSignal, "timeout").mockReturnValue(timeLimit.signal);
  const send = globalThis.fetch;
  vi.stubGlobal("fetch", async (...request) => {
    const reply = await send(...request);
    return new Response(callingBeforeTheSecondRead(reply.body, reachTimeLimit), reply);
  });
  return timeLimit.signal;
}

describe.each(CHECKS)("%s of a custom Anthropic provider", (_name, check) => {
  const checkAt = async (details) => check(await saveAccount(details));

  it.each(["", "/", "/v1", "/v1/", "/v1/messages", "/v1/messages/", "/team/v1"])(
    "asks the address chat asks when the base URL ends in '%s'",
    async (ending) => {
      const account = await saveAccount({ baseUrl: origin + ending });
      const body = { model: MODEL, max_tokens: 1, messages: [{ role: "user", content: "test" }] };

      await getExecutor(account.provider).execute({
        model: MODEL,
        body,
        stream: false,
        credentials: account,
      });
      expect(await check(account)).toMatchObject({ valid: true, error: null });

      const [chat, ...checks] = received.map((request) => request.path);
      expect(checks).toEqual([chat]);
    },
  );

  it("asks Anthropic itself when there is no base URL", async () => {
    const account = await saveAccount({});
    const fetchStub = vi.fn(async () => Response.json(anthropicError("x", "no"), { status: 401 }));
    vi.stubGlobal("fetch", fetchStub);

    await check(account);

    expect(fetchStub.mock.calls.map(([url]) => url)).toEqual([
      "https://api.anthropic.com/v1/messages",
    ]);
  });

  it.each([
    ["a message", 200, MESSAGE],
    ["a message without content yet", 200, { ...MESSAGE, content: [] }],
    ["a message streamed unasked", 200, STREAMED_MESSAGE],
    ["a refused request", 400, "no"],
    ["an unprocessable request", 422, "no"],
    ["a rate limit", 429, "slow down"],
    ["an overload", 529, "busy"],
    ["an overload as 503", 503, anthropicError("overloaded_error", "Overloaded")],
    ["an unknown model", 404, anthropicError("not_found_error", `model: ${MODEL}`)],
    ["a model out of reach", 403, anthropicError("permission_error", `No access to '${MODEL}'.`)],
  ])("passes a key after %s", async (_answer, status, body) => {
    answer = answering(status, body);
    expect(await checkAt({ baseUrl: origin })).toMatchObject({ valid: true, error: null });
  });

  const REFUSED = "Check that it's the right key for this service.";
  const FAILURES = [
    [401, anthropicError("authentication_error", "no"), `Key refused (401). ${REFUSED}`],
    [403, "no", `Key refused (403). ${REFUSED}`],
    [
      403,
      anthropicError("authentication_error", `bad key for ${MODEL}`),
      `Key refused (403). ${REFUSED}`,
    ],
    [
      403,
      anthropicError("permission_error", `no access to ${MODEL}-next`),
      `Key refused (403). ${REFUSED}`,
    ],
    [
      404,
      anthropicError("not_found_error", "Not found"),
      "Key not checked: 404 from ADDRESS. Check the base URL.",
    ],
    [404, `no ${MODEL}`, "Key not checked: 404 from ADDRESS. Check the base URL."],
    [405, "no", "Key not checked: 405 from ADDRESS. Check the base URL."],
    [500, "no", "Key not checked: 500 from ADDRESS. Try again later."],
    [503, "no", "Key not checked: 503 from ADDRESS. Try again later."],
    [
      503,
      anthropicError("api_error", "down"),
      "Key not checked: 503 from ADDRESS. Try again later.",
    ],
    [
      200,
      "<!DOCTYPE html><p>Sign in",
      "Key not checked: web page (200) from ADDRESS. Check the base URL.",
    ],
    [200, { data: [] }, "Key not checked: no model reply (200) from ADDRESS. Check the base URL."],
    [
      200,
      anthropicError("authentication_error", "no"),
      "Key not checked: no model reply (200) from ADDRESS. Check the base URL.",
    ],
    [402, "no", "Key not checked: 402 from ADDRESS."],
  ];

  it.each(FAILURES)("fails after a %i with %j", async (status, body, message) => {
    answer = answering(status, body);
    const error = message.replace("ADDRESS", `${origin}/v1/messages`);
    expect(await checkAt({ baseUrl: `${origin}/v1` })).toMatchObject({ valid: false, error });
  });

  it("recognises a web page by its content type, however that is written", async () => {
    answer = answering(200, "<!-- lab --><p>Sign in", "Text/HTML; charset=utf-8");
    expect(await checkAt({ baseUrl: origin })).toMatchObject({
      valid: false,
      error: `Key not checked: web page (200) from ${origin}/messages. Check the base URL.`,
    });
  });

  const comesBackUnencrypted = ([status]) => [401, 403, 500, 503].includes(status);
  const ACCEPTED_ONLY_WHEN_ENCRYPTED = [
    [529, "busy", "Key not checked: 529 from ADDRESS. Try again later."],
    [
      503,
      anthropicError("overloaded_error", "Overloaded"),
      "Key not checked: 503 from ADDRESS. Try again later.",
    ],
    [
      403,
      anthropicError("permission_error", `No access to '${MODEL}'.`),
      `Key refused (403). ${REFUSED}`,
    ],
  ];
  it.each([
    ["encrypted", "answerAsModel", FAILURES],
    [
      "unencrypted",
      "answerAsHost",
      [...FAILURES.filter(comesBackUnencrypted), ...ACCEPTED_ONLY_WHEN_ENCRYPTED],
    ],
  ])(
    "says the same after %s answers of an encrypted endpoint",
    async (_how, answerAs, failures) => {
      const { hostUrl: baseUrl, publicKey: encryptionPublicKey } = encrypted;
      const account = await saveAccount({ baseUrl, encryptionPublicKey });
      for (const [status, body, message] of failures) {
        encrypted[answerAs] = answering(status, body);
        const error = message.replace("ADDRESS", `${baseUrl}/messages`);
        expect(await check(account)).toMatchObject({ valid: false, error });
      }
    },
  );

  it.each([
    [200, "The server's reply wasn't encrypted."],
    [
      429,
      "The server didn't decrypt the request (429). Check the base URL and that the decryption server is running",
    ],
  ])("keeps the encryption's own text after an unencrypted %i", async (status, error) => {
    encrypted.answerAsHost = answering(status, MESSAGE);
    const { hostUrl: baseUrl, publicKey: encryptionPublicKey } = encrypted;
    expect(await checkAt({ baseUrl, encryptionPublicKey })).toMatchObject({ valid: false, error });
  });

  it("keeps the encryption's own text when the reply is cut short", async () => {
    encrypted.tamper = (bytes) => bytes.subarray(0, -1);
    const { hostUrl: baseUrl, publicKey: encryptionPublicKey } = encrypted;
    expect(await checkAt({ baseUrl, encryptionPublicKey })).toMatchObject({
      valid: false,
      error: "The encrypted reply was changed or cut short.",
    });
  });

  const noAnswerFrom = (address) =>
    `Key not checked: no answer from ${address}. Check the base URL and the key, then try again.`;

  it("fails when the service closes the connection", async () => {
    answer = (_request, response) => response.destroy();
    expect(await checkAt({ baseUrl: origin })).toMatchObject({
      valid: false,
      error: noAnswerFrom(`${origin}/messages`),
    });
  });

  it("says that no answer came when an encrypted reply stalls until the time limit", async () => {
    const timeLimit = reachTheTimeLimitAfterTheStartOfTheReply();
    encrypted.answerAsHost = (_request, response) => {
      response.writeHead(200, { "content-type": "application/vnd.regent.sealed-response" });
      return response.write(Buffer.alloc(32));
    };
    const { hostUrl: baseUrl, publicKey: encryptionPublicKey } = encrypted;
    expect(await checkAt({ baseUrl, encryptionPublicKey })).toMatchObject({
      valid: false,
      error: noAnswerFrom(`${baseUrl}/messages`),
    });
    expect(timeLimit.aborted).toBe(true);
  });

  describe("shows and logs no secret", () => {
    it.each([200, 401, 403, 404, 500])(
      "when the service repeats the key in a %i",
      async (status) => {
        answer = ({ headers }, response) =>
          answering(status, anthropicError("x", `own text ${inspect(headers)}`))(null, response);
        const account = await saveAccount({ baseUrl: origin });

        const shown = await everythingShown(account, await check(account));

        expect(received[0].headers["x-api-key"]).toBe(KEY);
        for (const secret of SECRETS) expect(shown).not.toContain(secret);
      },
    );

    it.each([
      ["a key with a line break", { apiKey: `${KEY}\nrest` }, () => origin],
      [
        "a base URL with a password",
        {},
        () => `${origin.replace("//", "//user:url-password@")}/v1?token=url-password`,
      ],
      ["a base URL without a scheme", {}, () => "user:url-password@lab.example/v1"],
      ["a base URL that repeats the key", {}, () => `http://127.0.0.1:1/${KEY}`],
    ])("for %s, also behind a proxy", async (_name, details, baseUrl) => {
      const account = await saveAccount({ ...details, baseUrl: baseUrl() });
      for (const proxy of ["", DEAD_PROXY]) {
        vi.stubEnv("HTTP_PROXY", proxy);
        vi.stubEnv("NO_PROXY", "");
        const result = await check(account);
        vi.stubEnv("HTTP_PROXY", "");

        expect(result.error).toMatch(/^Key not checked: no answer from /);
        const shown = await everythingShown(account, result);
        for (const secret of SECRETS) expect(shown).not.toContain(secret);
      }
      expect(received).toEqual([]);
    });
  });
});

describe("the connection test through a relay", () => {
  const testThroughRelay = async (details) => {
    const relay = await db.createProxyPool({ name: "Relay", proxyUrl: origin, type: "vercel" });
    const baseUrl = "https://user:url-password@lab.example/v1";
    const account = await saveAccount({ baseUrl, proxyPoolId: relay.id, ...details });
    const result = await runConnectionTest(account);
    return { result, shown: await everythingShown(account, result) };
  };

  it("passes a right key when the base URL has a password", async () => {
    const { result, shown } = await testThroughRelay({});

    expect(result).toMatchObject({ valid: true, error: null });
    expect(received[0].headers).toMatchObject({
      "x-relay-target": "https://lab.example",
      "x-relay-path": "/v1/messages",
    });
    for (const secret of SECRETS) expect(shown).not.toContain(secret);
  });

  it("shows and logs no secret for a key with a line break", async () => {
    const { result, shown } = await testThroughRelay({ apiKey: `${KEY}\nrest` });

    expect(result.error).toMatch(/^Key not checked: no answer from /);
    expect(received).toEqual([]);
    for (const secret of SECRETS) expect(shown).not.toContain(secret);
  });
});

it("the connection test says that the account's proxy failed and nothing of its error", async () => {
  const account = await saveAccount({
    baseUrl: origin,
    connectionProxyEnabled: true,
    connectionProxyUrl: DEAD_PROXY,
  });

  const result = await runConnectionTest(account);

  const error = "Key not checked: proxy failed. Check the account's proxy.";
  expect(result).toMatchObject({ valid: false, error });
  expect(await db.getProviderConnectionById(account.id)).toMatchObject({
    testStatus: "error",
    lastError: error,
  });
  expect(received).toEqual([]);
});
