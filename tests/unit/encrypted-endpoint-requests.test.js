import fs from "node:fs";
import os from "node:os";
import path from "node:path";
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
import { sealedChunks, startEncryptedEndpoint } from "./helpers/encryptedEndpoint.js";
import { settleUnderFakeClock } from "./helpers/fakeClock.js";

const PROMPT = "Où est la clé ? 🔑 SECRET-PROMPT";
const SEALED = "application/vnd.regent.sealed-request";
const TOOL = {
  name: "read_file",
  description: "Reads a file",
  schema: { type: "object", properties: { path: { type: "string" } } },
};
const CALL = '{"path":"notes.md"}';

const folder = fs.mkdtempSync(path.join(os.tmpdir(), "regent-encrypted-requests-"));
let endpoint, db, adapter, handleChat, handleEmbeddings, sendFromTranslator, testSingleConnection;
let DefaultExecutor, handleSystemone;

beforeAll(async () => {
  vi.stubEnv("DATA_DIR", folder);
  vi.stubEnv("ENABLE_TRANSLATOR", "true");
  delete global._dbAdapter;
  vi.resetModules();
  db = await import("@/lib/db/index.js");
  adapter = await (await import("@/lib/db/driver.js")).getAdapter();
  await db.updateSettings({ requireApiKey: false });
  ({ handleChat } = await import("../../src/sse/handlers/chat.js"));
  ({ handleEmbeddings } = await import("../../src/sse/handlers/embeddings.js"));
  ({ handleSystemone } = await import("../../src/sse/handlers/systemone.js"));
  ({ POST: sendFromTranslator } = await import("../../src/app/api/translator/send/route.js"));
  ({ testSingleConnection } = await import("../../src/app/api/providers/[id]/test/testUtils.js"));
  ({ DefaultExecutor } = await import("../../open-sse/executors/default.js"));
  endpoint = await startEncryptedEndpoint();
});

afterAll(() => {
  endpoint.stop();
  global._dbAdapter?.instance?.close?.();
  delete global._dbAdapter;
  vi.unstubAllEnvs();
  fs.rmSync(folder, { recursive: true, force: true });
});

beforeEach(() => {
  endpoint.reset();
  for (const table of ["providerConnections", "usageHistory"]) adapter.run(`DELETE FROM ${table}`);
  for (const level of ["log", "info", "warn", "error", "debug"]) {
    vi.spyOn(console, level).mockImplementation(() => {});
  }
});

afterEach(() => vi.restoreAllMocks());

const event = (value, name) =>
  `${name ? `event: ${name}\n` : ""}data: ${JSON.stringify(value)}\n\n`;
const claudeEvent = (value) => event(value, value.type);

const chatUsage = { prompt_tokens: 11, completion_tokens: 7, total_tokens: 18 };
const chatChunk = (delta, finish_reason = null, extra = {}) =>
  event({
    id: "chatcmpl-invented01",
    object: "chat.completion.chunk",
    created: 1,
    model: "m",
    choices: [{ index: 0, delta, finish_reason }],
    ...extra,
  });
const chatCall = { id: "call_1", type: "function", function: { name: TOOL.name, arguments: CALL } };
const CHAT = {
  provider: "openai-compatible-chat-home",
  clientPath: "/v1/chat/completions",
  request: {
    messages: [{ role: "user", content: PROMPT }],
    tools: [
      {
        type: "function",
        function: { name: TOOL.name, description: TOOL.description, parameters: TOOL.schema },
      },
    ],
  },
  parts: [
    chatChunk({ role: "assistant", reasoning_content: "Let me look." }),
    chatChunk({ content: "Under the mat." }),
    chatChunk({ tool_calls: [{ index: 0, ...chatCall }] }),
    chatChunk({}, "tool_calls", { usage: chatUsage }),
    "data: [DONE]\n\n",
  ],
  whole: {
    id: "chatcmpl-invented01",
    object: "chat.completion",
    created: 1,
    model: "m",
    choices: [
      {
        index: 0,
        message: {
          role: "assistant",
          reasoning_content: "Let me look.",
          content: "Under the mat.",
          tool_calls: [chatCall],
        },
        finish_reason: "tool_calls",
      },
    ],
    usage: chatUsage,
  },
  replyHolds: ["Under the mat.", "read_file", "notes.md"],
};

const responsesMessage = {
  id: "msg_1",
  type: "message",
  role: "assistant",
  status: "completed",
  content: [{ type: "output_text", text: "Under the mat.", annotations: [] }],
};
const responsesCall = {
  id: "fc_1",
  type: "function_call",
  status: "completed",
  call_id: "call_1",
  name: TOOL.name,
  arguments: CALL,
};
const responsesReply = {
  id: "resp_1",
  object: "response",
  created_at: 1,
  status: "completed",
  model: "m",
  output: [responsesMessage, responsesCall],
  usage: { input_tokens: 11, output_tokens: 7, total_tokens: 18 },
};
const RESPONSES = {
  provider: "openai-compatible-responses-home",
  clientPath: "/v1/responses",
  request: {
    input: [{ type: "message", role: "user", content: [{ type: "input_text", text: PROMPT }] }],
    tools: [
      {
        type: "function",
        name: TOOL.name,
        description: TOOL.description,
        parameters: TOOL.schema,
      },
    ],
  },
  parts: [
    {
      type: "response.created",
      response: { ...responsesReply, status: "in_progress", output: [] },
    },
    { type: "response.output_item.added", output_index: 0, item: responsesMessage },
    {
      type: "response.output_text.delta",
      item_id: "msg_1",
      output_index: 0,
      content_index: 0,
      delta: "Under the mat.",
    },
    { type: "response.output_item.done", output_index: 0, item: responsesMessage },
    { type: "response.output_item.done", output_index: 1, item: responsesCall },
    { type: "response.completed", response: responsesReply },
  ].map(claudeEvent),
  whole: responsesReply,
  replyHolds: ["Under the mat.", "read_file", "notes.md"],
};

const claudeUsage = { input_tokens: 11, output_tokens: 7 };
const claudeMessage = { id: "msg_1", type: "message", role: "assistant", model: "m" };
const CLAUDE = {
  provider: "anthropic-compatible-home",
  clientPath: "/v1/messages",
  request: {
    max_tokens: 100,
    messages: [{ role: "user", content: PROMPT }],
    tools: [{ name: TOOL.name, description: TOOL.description, input_schema: TOOL.schema }],
  },
  parts: [
    { type: "message_start", message: { ...claudeMessage, content: [], usage: claudeUsage } },
    { type: "content_block_start", index: 0, content_block: { type: "thinking", thinking: "" } },
    {
      type: "content_block_delta",
      index: 0,
      delta: { type: "thinking_delta", thinking: "Let me look." },
    },
    {
      type: "content_block_delta",
      index: 0,
      delta: { type: "signature_delta", signature: "c2lnbmVk" },
    },
    { type: "content_block_stop", index: 0 },
    { type: "content_block_start", index: 1, content_block: { type: "text", text: "" } },
    {
      type: "content_block_delta",
      index: 1,
      delta: { type: "text_delta", text: "Under the mat." },
    },
    { type: "content_block_stop", index: 1 },
    {
      type: "content_block_start",
      index: 2,
      content_block: { type: "tool_use", id: "toolu_1", name: TOOL.name, input: {} },
    },
    {
      type: "content_block_delta",
      index: 2,
      delta: { type: "input_json_delta", partial_json: CALL },
    },
    { type: "content_block_stop", index: 2 },
    { type: "message_delta", delta: { stop_reason: "tool_use" }, usage: claudeUsage },
    { type: "message_stop" },
  ].map(claudeEvent),
  whole: {
    ...claudeMessage,
    content: [
      { type: "thinking", thinking: "Let me look.", signature: "c2lnbmVk" },
      { type: "text", text: "Under the mat." },
      { type: "tool_use", id: "toolu_1", name: TOOL.name, input: JSON.parse(CALL) },
    ],
    stop_reason: "tool_use",
    usage: claudeUsage,
  },
  replyHolds: ["Let me look.", "c2lnbmVk", "Under the mat.", "read_file", "notes.md"],
};

const FORMATS = [
  ["Chat Completions", CHAT],
  ["Responses", RESPONSES],
  ["Anthropic Messages", CLAUDE],
];

const answerWith = (format) => (request, response) => {
  if (JSON.parse(request.body).stream) {
    response.writeHead(200, { "content-type": "text/event-stream" });
    for (const part of format.parts) response.write(part);
    response.end();
  } else {
    response.writeHead(200, { "content-type": "application/json" });
    response.end(JSON.stringify(format.whole));
  }
};

const EMBEDDING = {
  object: "list",
  model: "m",
  data: [{ object: "embedding", index: 0, embedding: [0.25, -0.5] }],
  usage: { prompt_tokens: 11, total_tokens: 11 },
};

const answerJson = (status, value) => (_request, response) => {
  response.writeHead(status, { "content-type": "application/json" });
  response.end(JSON.stringify(value));
  return true;
};

const connect = (provider, { encryptionPublicKey, baseUrl = endpoint.hostUrl, name = "home" }) =>
  db.createProviderConnection({
    provider,
    authType: "apikey",
    name,
    apiKey: `invented-key-${name}`,
    isActive: true,
    providerSpecificData: { baseUrl, encryptionPublicKey },
  });
const connectEncrypted = (provider, options) =>
  connect(provider, { encryptionPublicKey: endpoint.publicKey, ...options });

const readReply = async (response) => ({ status: response.status, text: await response.text() });

async function send(format, { stream, model = `${format.provider}/m` }) {
  const response = await handleChat(
    new Request(`http://localhost${format.clientPath}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ ...format.request, model, stream }),
    }),
  );
  return readReply(response);
}

const embed = async (provider) =>
  readReply(
    await handleEmbeddings(
      new Request("http://localhost/v1/embeddings", {
        method: "POST",
        body: JSON.stringify({ model: `${provider}/m`, input: PROMPT }),
      }),
    ),
  );

async function usageRow() {
  const countRows = () => adapter.all("SELECT * FROM usageHistory");
  await vi.waitFor(() => expect(countRows()).toHaveLength(1));
  const [{ promptTokens, completionTokens, cost, status, tokens }] = countRows();
  adapter.run("DELETE FROM usageHistory");
  return { promptTokens, completionTokens, cost, status, tokens };
}

function expectNothingReadableAtHost() {
  expect(endpoint.seenByHost.length).toBeGreaterThan(0);
  for (const { headers, body } of endpoint.seenByHost) {
    expect(headers["content-type"]).toBe(SEALED);
    for (const text of ["SECRET-PROMPT", "messages", "input", '"model"', TOOL.name]) {
      expect(body.includes(text)).toBe(false);
    }
  }
}

const withoutTimes = (text) => text.replace(/"(created|created_at)":\d+/g, '"$1":0');

async function throughBothEndpoints(provider, request) {
  await db.updatePricing({ [provider]: { m: { input: 1_000_000, output: 2_000_000 } } });
  const plain = await connect(provider, { baseUrl: endpoint.modelUrl });
  const plainReply = await request();
  const plainUsage = await usageRow();
  await db.deleteProviderConnection(plain.id);
  await connectEncrypted(provider);
  const encryptedReply = await request();
  return { plainReply, plainUsage, encryptedReply, encryptedUsage: await usageRow() };
}

function expectSameAsWithoutKey({ plainReply, plainUsage, encryptedReply, encryptedUsage }) {
  expect(plainReply.status).toBe(200);
  expect(encryptedReply.status).toBe(200);
  expect(withoutTimes(encryptedReply.text)).toBe(withoutTimes(plainReply.text));
  expect(encryptedUsage).toEqual(plainUsage);
  expect(plainUsage.cost).toBeGreaterThan(0);

  expectNothingReadableAtHost();
  const [plain, decrypted] = endpoint.seenByModel;
  expect(plain.headers["content-type"]).toBe("application/json");
  expect(plain.body.toString()).toContain(PROMPT);
  expect(decrypted.body.equals(plain.body)).toBe(true);
  expect(decrypted.url).toBe(plain.url);
  expect(decrypted.headers.authorization).toBe(plain.headers.authorization);
}

describe.each(FORMATS)("a %s request to an encrypted endpoint", (_name, format) => {
  beforeEach(() => {
    endpoint.answerAsModel = answerWith(format);
  });

  it.each([
    ["streamed", true],
    ["whole", false],
  ])(
    "gets the %s reply of an endpoint with no key, and the host reads none of it",
    async (_how, stream) => {
      const outcome = await throughBothEndpoints(format.provider, () => send(format, { stream }));

      expectSameAsWithoutKey(outcome);
      for (const text of format.replyHolds) expect(outcome.encryptedReply.text).toContain(text);
    },
  );

  const joined = ({ nonce, chunks }) => Buffer.concat([nonce, ...chunks]);
  it.each([
    [
      "changed",
      (bytes) => {
        const sealed = sealedChunks(bytes);
        const changed = Buffer.from(sealed.chunks[2]);
        changed[8] ^= 1;
        return joined({ ...sealed, chunks: sealed.chunks.with(2, changed) });
      },
    ],
    [
      "missing",
      (bytes) => {
        const sealed = sealedChunks(bytes);
        return joined({ ...sealed, chunks: sealed.chunks.toSpliced(2, 1) });
      },
    ],
    [
      "cut off before the end mark",
      (bytes) => {
        const sealed = sealedChunks(bytes);
        return joined({ ...sealed, chunks: sealed.chunks.slice(0, -1) });
      },
    ],
  ])("ends in an error when a chunk is %s", async (_fault, tamper) => {
    endpoint.answerAsModel = async (_request, response) => {
      response.writeHead(200, { "content-type": "text/event-stream" });
      for (const part of format.parts.slice(0, -1)) {
        response.write(part);
        await new Promise((written) => setImmediate(written));
      }
      response.end();
    };
    endpoint.tamper = tamper;
    await connectEncrypted(format.provider);

    const { text } = await send(format, { stream: true });

    const events = text.split("\n\n").filter((sent) => sent && sent !== "data: [DONE]");
    expect(events.at(-1)).toMatch(/"finish_reason":"error"|"type":"(error|response\.failed)"/);
    expect(text).not.toMatch(/"type":"(message_stop|response\.completed)"/);
  });

  it("fails when a whole reply is cut off", async () => {
    endpoint.tamper = (bytes) => bytes.subarray(0, -1);
    await connectEncrypted(format.provider);

    const { status, text } = await send(format, { stream: false });

    expect(status).toBe(503);
    expect(text).not.toContain("Under the mat.");
  });

  it("gets the server's own message when the key belongs to another server", async () => {
    const other = await startEncryptedEndpoint();
    other.stop();
    await connect(format.provider, { encryptionPublicKey: other.publicKey });

    const { status, text } = await send(format, { stream: true });

    expect(status).toBe(400);
    expect(text).toContain("couldn't be decrypted with this server's key");
    expect(endpoint.seenByModel).toEqual([]);
  });

  it("fails and sends nothing when the key is unreadable", async () => {
    await connect(format.provider, { encryptionPublicKey: "not a key" });

    const { status, text } = await send(format, { stream: true });

    expect(status).toBeGreaterThanOrEqual(500);
    expect(text).toContain("The public key isn't valid.");
    expect(endpoint.seenByHost).toEqual([]);
  });

  it("fails when the reply comes back unencrypted", async () => {
    endpoint.answerAsHost = answerJson(200, format.whole);
    await connectEncrypted(format.provider);

    const { status, text } = await send(format, { stream: false });

    expect(status).toBeGreaterThanOrEqual(500);
    expect(text).toContain("The server's reply wasn't encrypted.");
    expect(endpoint.seenByHost).toHaveLength(1);
  });
});

describe("an embeddings request to an encrypted endpoint", () => {
  it.each([CHAT.provider, "custom-embedding-home"])(
    "gets the reply of an endpoint with no key, and the host reads none of it (%s)",
    async (provider) => {
      endpoint.answerAsModel = answerJson(200, EMBEDDING);

      const outcome = await throughBothEndpoints(provider, () => embed(provider));

      expectSameAsWithoutKey(outcome);
      expect(JSON.parse(outcome.encryptedReply.text)).toEqual(EMBEDDING);
    },
  );

  it("fails with the cause when the key is unreadable or the reply is unencrypted", async () => {
    const { id } = await connect(CHAT.provider, { encryptionPublicKey: "not a key" });
    expect((await embed(CHAT.provider)).text).toContain("The public key isn't valid.");
    expect(endpoint.seenByHost).toEqual([]);

    await db.deleteProviderConnection(id);
    await connectEncrypted(CHAT.provider);
    endpoint.answerAsHost = answerJson(200, EMBEDDING);
    const { status, text } = await embed(CHAT.provider);
    expect(status).toBeGreaterThanOrEqual(500);
    expect(text).toContain("The server's reply wasn't encrypted.");
  });
});

const answerFirst = (status) => (_request, response) => {
  if (endpoint.seenByHost.length > 1) return false;
  return answerJson(status, { error: { message: "from the host" } })(_request, response);
};

describe("after a failure of the host", () => {
  beforeEach(() => {
    endpoint.answerAsModel = answerWith(CHAT);
  });

  it("an unencrypted 503 is retried, encrypted again", async () => {
    endpoint.answerAsHost = answerFirst(503);
    await connectEncrypted(CHAT.provider);

    const { text } = await settleUnderFakeClock(() => send(CHAT, { stream: false }));

    expect(text).toContain("Under the mat.");
    expect(endpoint.seenByHost).toHaveLength(2);
    expectNothingReadableAtHost();
  });

  it("an unencrypted 401 moves on to the endpoint's next account", async () => {
    endpoint.answerAsHost = answerFirst(401);
    await connectEncrypted(CHAT.provider, { name: "first" });
    await connectEncrypted(CHAT.provider, { name: "second" });

    const { text } = await settleUnderFakeClock(() => send(CHAT, { stream: false }));

    expect(text).toContain("Under the mat.");
    const [first, second] = endpoint.seenByHost.map(({ headers }) => headers.authorization);
    expect(first).not.toBe(second);
    expectNothingReadableAtHost();
  });

  it("a combo moves on when the reply comes back unencrypted", async () => {
    endpoint.answerAsHost = answerJson(200, CHAT.whole);
    await connectEncrypted(CHAT.provider);
    await connect("openai-compatible-chat-backup", { baseUrl: endpoint.modelUrl });
    await db.createCombo({
      name: "with-backup",
      models: [`${CHAT.provider}/m`, "openai-compatible-chat-backup/m"],
    });

    const { status, text } = await send(CHAT, { stream: false, model: "with-backup" });

    expect(status).toBe(200);
    expect(text).toContain("Under the mat.");
    expect(endpoint.seenByModel).toHaveLength(1);
  });

  it.each([
    ["chat", () => send(CHAT, { stream: false })],
    ["embeddings", () => embed(CHAT.provider)],
  ])("a %s request is encrypted again after a token refresh", async (_kind, request) => {
    endpoint.answerAsHost = answerFirst(401);
    vi.spyOn(DefaultExecutor.prototype, "refreshCredentials").mockResolvedValue({
      accessToken: "invented-new-token",
    });
    await connectEncrypted(CHAT.provider);

    expect((await request()).status).toBe(200);

    expect(endpoint.seenByHost).toHaveLength(2);
    expectNothingReadableAtHost();
  });
});

it("a System One request to an encrypted endpoint is refused", async () => {
  await connectEncrypted(CHAT.provider);

  const response = await handleSystemone(
    new Request("http://localhost/v1/systemone", {
      method: "POST",
      body: JSON.stringify({ model: `${CHAT.provider}/m`, state: PROMPT, questions: {} }),
    }),
  );

  expect(response.status).toBe(400);
  expect(endpoint.seenByHost).toEqual([]);
});

describe("the dashboard's own requests to an encrypted endpoint", () => {
  it("the translator's send is encrypted", async () => {
    endpoint.answerAsModel = answerWith(CHAT);
    await connectEncrypted(CHAT.provider);

    const response = await sendFromTranslator(
      new Request("http://localhost/api/translator/send", {
        method: "POST",
        body: JSON.stringify({
          provider: CHAT.provider,
          model: "m",
          body: { ...CHAT.request, model: "m", stream: true },
        }),
      }),
    );

    expect(await response.text()).toBe(CHAT.parts.join(""));
    expectNothingReadableAtHost();
  });

  it("an account's connection test is encrypted", async () => {
    endpoint.answerAsModel = answerWith(CLAUDE);
    const { id } = await connectEncrypted(CLAUDE.provider);

    expect(await testSingleConnection(id)).toMatchObject({ valid: true });

    expectNothingReadableAtHost();
    expect(JSON.parse(endpoint.seenByModel.at(-1).body)).toMatchObject({ max_tokens: 1 });
  });
});
