import { once } from "node:events";
import { createServer } from "node:http";
import { text } from "node:stream/consumers";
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

const caller = vi.hoisted(() => ({ isLocal: true }));
vi.mock("@/dashboardGuard", () => ({ isLocalRequest: () => caller.isLocal }));
vi.mock("@/lib/auth/dashboardSession", () => ({ hasDashboardSession: async () => true }));

import { POST } from "@/app/api/provider-nodes/validate/route.js";
import { generateKeyPair } from "../../sealed-server/protocol.js";

const RIGHT_KEY = "invented-right-key";
const MODEL_REPLY = { type: "message", role: "assistant", content: [] };

const answerJson = (response, status, value) => {
  response.writeHead(status, { "content-type": "application/json" });
  response.end(JSON.stringify(value));
};
const answerModelList = (status) => (request, response) => {
  if (request.url.endsWith("/models")) return answerJson(response, status, {});
  return answerMessagesOnly(request, response);
};
const answerMessagesOnly = ({ url, headers }, response) => {
  if (!url.endsWith("/messages")) return answerJson(response, 404, {});
  if (headers["x-api-key"] !== RIGHT_KEY) return answerJson(response, 401, {});
  return answerJson(response, 200, MODEL_REPLY);
};
const SEALED_REPLY_TYPE = "application/vnd.regent.sealed-response";
const CONNECTION_LOST = /UND_ERR_SOCKET|ECONNRESET/;
const cutOff = (response, status, contentType = "application/json") => {
  response.writeHead(status, { "content-type": contentType, "content-length": 100 });
  response.write("{", () => response.destroy());
};

let origin, server, answer, received, logged;

async function recordAndAnswer(request, response) {
  const { method, url } = request;
  received.push({ method, url, body: await text(request) });
  answer(request, response);
}

beforeAll(async () => {
  server = createServer((request, response) => {
    recordAndAnswer(request, response).catch(() => response.destroy());
  });
  await once(server.listen(0, "127.0.0.1"), "listening");
  origin = `http://127.0.0.1:${server.address().port}`;
});
afterAll(() => {
  server.close();
  server.closeAllConnections();
});
beforeEach(() => {
  caller.isLocal = true;
  answer = answerMessagesOnly;
  received = [];
  logged = [];
  for (const method of ["debug", "log", "info", "warn", "error"]) {
    vi.spyOn(console, method).mockImplementation((...entries) => logged.push(entries));
  }
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

async function check(fields) {
  const typed = { type: "anthropic-compatible", baseUrl: `${origin}/v1`, apiKey: RIGHT_KEY };
  const body = JSON.stringify({ ...typed, ...fields });
  const reply = await POST(new Request("http://localhost/api", { method: "POST", body }));
  return { status: reply.status, ...(await reply.json()) };
}

const pathsReceived = () => received.map(({ method, url }) => `${method} ${url}`);
const printed = (value) => inspect(value, { depth: null });

describe("the endpoint form's check of a custom Anthropic service without a model list", () => {
  it.each([
    ["/v1", "/v1"],
    ["/v1/", "/v1"],
    ["/v1/messages", "/v1"],
    ["/v1/messages/", "/v1"],
    ["", ""],
    ["/", ""],
    ["/messages", ""],
  ])("asks chat's address for the base URL ending %j", async (ending, base) => {
    for (const modelId of [undefined, "lab-model"]) {
      received = [];

      expect(await check({ baseUrl: origin + ending, modelId })).toEqual({
        status: 200,
        valid: true,
      });

      expect(pathsReceived()).toEqual([`GET ${base}/models`, `POST ${base}/messages`]);
      expect(JSON.parse(received[1].body)).toEqual({
        model: modelId ?? expect.stringMatching(/^claude-/),
        max_tokens: 1,
        messages: [{ role: "user", content: expect.any(String) }],
      });
    }
  });

  it.each([400, 405, 429, 500])("asks it when the model list answers %i", async (status) => {
    answer = answerModelList(status);

    expect(await check()).toEqual({ status: 200, valid: true });
  });

  it.each([
    [200, { valid: true }],
    [401, { valid: false, error: expect.stringContaining("Key refused (401).") }],
    [403, { valid: false, error: expect.stringContaining("Key refused (403).") }],
  ])("doesn't ask it when the model list answers %i", async (status, result) => {
    answer = answerModelList(status);

    expect(await check()).toEqual({ status: 200, ...result });
    expect(pathsReceived()).toEqual(["GET /v1/models"]);
  });

  it("refuses a wrong key", async () => {
    expect(await check({ apiKey: "invented-wrong-key" })).toEqual({
      status: 200,
      valid: false,
      error: "Key refused (401). Check that it's the right key for this service.",
    });
  });

  it("doesn't pass when chat's address isn't there either", async () => {
    answer = (_request, response) => answerJson(response, 404, {});

    expect(await check()).toEqual({
      status: 200,
      valid: false,
      error: `Key not checked: 404 from ${origin}/v1/messages. Check the base URL.`,
    });
  });

  it("gives up on an answer that never ends, after 10 seconds", async () => {
    const limit = new AbortController();
    const timeout = vi.spyOn(AbortSignal, "timeout").mockReturnValue(limit.signal);
    answer = ({ url }, response) => {
      if (!url.endsWith("/messages")) return answerJson(response, 404, {});
      response.writeHead(200);
      response.write("{");
    };
    const send = fetch;
    vi.stubGlobal("fetch", async (url, options) => {
      const reply = await send(url, options);
      if (reply.ok) {
        setImmediate(() => limit.abort(new DOMException("too slow", "TimeoutError")));
      }
      return reply;
    });

    expect((await check()).error).toContain("Key not checked: no answer from");
    expect(timeout).toHaveBeenCalledWith(10000);
    expect(printed(logged)).toContain("[TimeoutError]: too slow");
  });

  it.each([
    [200, "Key not checked: no answer from"],
    [500, "Key not checked: 500 from"],
  ])("logs that an answer with status %i was cut off", async (status, message) => {
    answer = ({ url }, response) =>
      url.endsWith("/messages") ? cutOff(response, status) : answerJson(response, 404, {});

    expect((await check()).error).toContain(message);
    expect(printed(logged)).toMatch(CONNECTION_LOST);
  });

  it.each(["/models", "/messages"])(
    "names %s when it gave no answer and logs why",
    async (path) => {
      answer = ({ url, socket }, response) =>
        url.endsWith(path) ? socket.destroy() : answerJson(response, 404, {});

      expect(await check()).toEqual({
        status: 200,
        valid: false,
        error: `Key not checked: no answer from ${origin}/v1${path}. Check the base URL and the key, then try again.`,
      });
      expect(printed(logged)).toMatch(CONNECTION_LOST);
    },
  );
});

describe("the encryption test of an endpoint with a public key", () => {
  it.each([
    ["anthropic-compatible", 401, "Key refused (401). Check that it's the right key"],
    ["anthropic-compatible", 503, "/v1/messages. Try again later."],
    ["openai-compatible", 401, "API key unauthorized"],
    ["openai-compatible", 503, "Server error - try again later"],
  ])("%s: says what an unencrypted %i means", async (type, status, message) => {
    const { publicKey } = await generateKeyPair();
    answer = (_request, response) => answerJson(response, status, {});

    const result = await check({ type, encryptionPublicKey: publicKey });

    expect(result).toEqual({
      status: 200,
      valid: false,
      error: expect.stringContaining(message),
    });
  });

  it("names chat's address when there was no answer", async () => {
    const { publicKey } = await generateKeyPair();
    answer = ({ socket }) => socket.destroy();

    expect((await check({ encryptionPublicKey: publicKey })).error).toContain(
      `Key not checked: no answer from ${origin}/v1/messages.`,
    );
    expect(printed(logged)).toMatch(CONNECTION_LOST);
  });

  it.each([
    ["anthropic-compatible", 404, "application/json", "didn't decrypt the request (404)"],
    ["anthropic-compatible", 200, SEALED_REPLY_TYPE, "changed or cut short"],
    ["openai-compatible", 404, "application/json", "didn't decrypt the request (404)"],
    ["openai-compatible", 200, SEALED_REPLY_TYPE, "changed or cut short"],
  ])("%s: logs that a %i of type %s was cut off", async (type, status, contentType, message) => {
    const { publicKey } = await generateKeyPair();
    answer = (_request, response) => cutOff(response, status, contentType);

    const { error } = await check({ type, encryptionPublicKey: publicKey });

    expect(error).toContain(message);
    expect(printed(logged)).toMatch(CONNECTION_LOST);
  });
});

describe("a redirect to an address the guard refuses", () => {
  const PUBLIC = "http://93.184.215.14/v1";

  it.each([
    ["anthropic-compatible", "/messages"],
    ["openai-compatible", "/chat/completions"],
  ])("is refused in the second request of %s", async (type, path) => {
    caller.isLocal = false;
    const send = vi.fn(async (url) =>
      url.endsWith(path)
        ? new Response(null, { status: 307, headers: { location: "http://169.254.169.254/" } })
        : new Response(null, { status: 404 }),
    );
    vi.stubGlobal("fetch", send);

    expect(await check({ type, baseUrl: PUBLIC, modelId: "lab-model" })).toEqual({
      status: 400,
      valid: false,
      error: "URL not allowed",
    });
    expect(send.mock.calls.map(([url]) => url)).toEqual([`${PUBLIC}/models`, PUBLIC + path]);
  });
});

describe.each(["anthropic-compatible", "openai-compatible", "custom-embedding"])(
  "the typed key of %s",
  (type) => {
    it.each([
      ["long", "invented-first\ninvented-second", /invented-/],
      ["short", "zq\nxj12", /zq|xj12/],
    ])(
      "stays out of the answer and the log with a line break inside a %s key",
      async (_, apiKey, partOfKey) => {
        const result = await check({ type, apiKey, modelId: "lab-model" });

        expect(result.valid).toBe(false);
        expect(printed([result, logged])).not.toMatch(partOfKey);
        expect(printed(logged)).toContain("invalid header value");
      },
    );

    it("is refused without logging the password in the base URL", async () => {
      const baseUrl = `${origin.replace("//", "//bob:pw-zq@")}/v1`;

      const result = await check({ type, baseUrl, modelId: "lab-model" });

      expect(result.valid).toBe(false);
      expect(printed([result, logged])).not.toContain("pw-zq");
      expect(printed(logged)).toContain("the base URL has a user name or password");
    });

    it("stays out of both when the service repeats it", async () => {
      answer = ({ url, headers }, response) =>
        answerJson(response, url.endsWith("/models") ? 404 : 500, {
          error: `account_blocked for ${headers.authorization}`,
        });

      const result = await check({ type, modelId: "lab-model" });

      expect(result.valid).toBe(false);
      expect(printed([result, logged])).not.toContain(RIGHT_KEY);
    });
  },
);

it.each([RIGHT_KEY, "zq12"])(
  "masks the key %s the embedding service repeats where its text is cut",
  async (apiKey) => {
    answer = (_request, response) => {
      response.writeHead(500);
      response.end(`${"x".repeat(190)}${apiKey} is blocked`);
    };

    const { error } = await check({ type: "custom-embedding", apiKey, modelId: "lab-model" });

    expect(error).toBe(`Embeddings request failed (500): ${"x".repeat(190)}[REDACTED]`);
  },
);

it("logs that the embedding service's error text was cut off", async () => {
  answer = (_request, response) => cutOff(response, 500);

  const { error } = await check({ type: "custom-embedding", modelId: "lab-model" });

  expect(error).toBe("Embeddings request failed (500)");
  expect(printed(logged)).toMatch(CONNECTION_LOST);
});

it("a body that isn't JSON is refused without logging it", async () => {
  const body = `{"apiKey":"${RIGHT_KEY}"`;

  const reply = await POST(new Request("http://localhost/api", { method: "POST", body }));

  expect(reply.status).toBe(400);
  expect(printed(logged)).not.toContain(RIGHT_KEY);
});
