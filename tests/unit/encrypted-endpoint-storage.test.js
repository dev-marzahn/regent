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
import { handleComboChat, handleFusionChat } from "../../open-sse/services/combo.js";
import {
  contentNotSaved,
  errorToSave,
  requestDetailToSave,
} from "../../open-sse/utils/sealedEndpoint.js";
import { settleUnderFakeClock } from "./helpers/fakeClock.js";

const providerFetch = vi.fn();
vi.mock("../../open-sse/utils/proxyFetch.js", async (importActual) => ({
  ...(await importActual()),
  proxyAwareFetch: (...args) => providerFetch(...args),
}));

const PROMPT = "MARKER-prompt";
const REPLY = "MARKER-reply";
const FAILURE = "MARKER-failure";
const CONTENT = /MARKER-\w+/g;
const USAGE = { prompt_tokens: 11, completion_tokens: 7, total_tokens: 18 };
const KEY = "hSDwCYkwp1R0i33ctD73Wg2_Og0mOBr066SpjqqbTmo";

const folder = fs.mkdtempSync(path.join(os.tmpdir(), "regent-encrypted-endpoint-"));
const logsFolder = path.join(folder, "request-logs");
const printed = [];
let db,
  handleChat,
  handleEmbeddings,
  requestTrace,
  adapter,
  flushRequestDetails,
  testSingleConnection,
  sendFromTranslator;

beforeAll(async () => {
  vi.stubEnv("DATA_DIR", folder);
  vi.stubEnv("ENABLE_REQUEST_LOGS", "true");
  vi.stubEnv("REQUEST_LOGS_DIR", logsFolder);
  vi.stubEnv("LOG_LEVEL", "debug");
  delete global._dbAdapter;
  vi.resetModules();
  db = await import("@/lib/db/index.js");
  adapter = await (await import("@/lib/db/driver.js")).getAdapter();
  await db.updateSettings({ requireApiKey: false });
  ({ flushRequestDetails } = await import("@/lib/db/repos/requestDetailsRepo.js"));
  requestTrace = await import("@/lib/requestTrace.js");
  ({ handleChat } = await import("../../src/sse/handlers/chat.js"));
  ({ testSingleConnection } = await import("../../src/app/api/providers/[id]/test/testUtils.js"));
  ({ POST: sendFromTranslator } = await import("../../src/app/api/translator/send/route.js"));
  ({ handleEmbeddings } = await import("../../src/sse/handlers/embeddings.js"));
});

afterAll(() => {
  global._dbAdapter?.instance?.close?.();
  delete global._dbAdapter;
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  fs.rmSync(folder, { recursive: true, force: true });
});

beforeEach(() => {
  printed.length = 0;
  for (const level of ["log", "info", "warn", "error", "debug"]) {
    vi.spyOn(console, level).mockImplementation((...args) => {
      printed.push(args.map((arg) => (arg instanceof Error ? arg.stack : String(arg))).join(" "));
    });
  }
  for (const table of ["providerConnections", "requestDetails", "requestTraces", "usageHistory"]) {
    adapter.run(`DELETE FROM ${table}`);
  }
  fs.rmSync(logsFolder, { recursive: true, force: true });
});

afterEach(() => vi.restoreAllMocks());

const event = (value) => `data: ${JSON.stringify(value)}\n\n`;
const chatChunk = (delta, extra = {}) =>
  event({
    id: "c1",
    object: "chat.completion.chunk",
    model: "m",
    choices: [{ index: 0, delta, finish_reason: null }],
    ...extra,
  });
const CHAT_ANSWER = chatChunk({ role: "assistant", content: REPLY });

const CHAT = {
  provider: "openai-compatible-chat-home",
  answer: CHAT_ANSWER,
  stream:
    CHAT_ANSWER +
    event({ id: "c1", choices: [{ index: 0, delta: {}, finish_reason: "stop" }], usage: USAGE }) +
    "data: [DONE]\n\n",
  whole: {
    id: "c1",
    object: "chat.completion",
    model: "m",
    choices: [{ index: 0, message: { role: "assistant", content: REPLY }, finish_reason: "stop" }],
    usage: USAGE,
  },
};
const responsesUsage = { input_tokens: 11, output_tokens: 7, total_tokens: 18 };
const responsesReply = {
  id: "r1",
  object: "response",
  status: "completed",
  model: "m",
  output: [{ type: "message", role: "assistant", content: [{ type: "output_text", text: REPLY }] }],
  usage: responsesUsage,
};
const RESPONSES_ANSWER = event({
  type: "response.output_text.delta",
  item_id: "1",
  output_index: 0,
  delta: REPLY,
});
const RESPONSES = {
  provider: "openai-compatible-responses-home",
  answer: RESPONSES_ANSWER,
  stream: RESPONSES_ANSWER + event({ type: "response.completed", response: responsesReply }),
  whole: responsesReply,
};
const claudeUsage = { input_tokens: 11, output_tokens: 7 };
const CLAUDE_ANSWER =
  event({ type: "message_start", message: { id: "msg_1", model: "m", usage: claudeUsage } }) +
  event({ type: "content_block_delta", index: 0, delta: { type: "text_delta", text: REPLY } });
const CLAUDE = {
  provider: "anthropic-compatible-home",
  answer: CLAUDE_ANSWER,
  stream:
    CLAUDE_ANSWER +
    event({
      type: "message_delta",
      delta: { stop_reason: "end_turn" },
      usage: { output_tokens: 7 },
    }) +
    event({ type: "message_stop" }),
  whole: {
    id: "msg_1",
    type: "message",
    role: "assistant",
    model: "m",
    content: [{ type: "text", text: REPLY }],
    stop_reason: "end_turn",
    usage: claudeUsage,
  },
};
const UPSTREAMS = [
  ["Chat Completions", CHAT],
  ["Responses", RESPONSES],
  ["Anthropic Messages", CLAUDE],
];

const SSE = { headers: { "content-type": "text/event-stream" } };
const succeeds = ({ stream, whole }, streamed) =>
  streamed ? new Response(stream, SSE) : Response.json(whole);
const refuses = () => Response.json({ error: { message: FAILURE } }, { status: 422 });
const failsToDecrypt = ({ answer }, streamed) => {
  const type = streamed ? "text/event-stream" : "application/json";
  let sent = false;
  const body = new ReadableStream({
    pull(controller) {
      if (sent) return controller.error(new Error(FAILURE));
      sent = true;
      controller.enqueue(new TextEncoder().encode(answer));
    },
  });
  return new Response(body, { headers: { "content-type": type } });
};
const reportsErrorInReply = ({ answer }, streamed) =>
  streamed
    ? new Response(answer + event({ type: "error", error: { message: FAILURE } }), SSE)
    : Response.json({ error: { message: FAILURE } });
const breaksItsFormat = ({ answer }, streamed) =>
  streamed
    ? new Response(`${answer}data: {"broken ${REPLY}\n\n`, SSE)
    : new Response(`{"broken ${REPLY}`, { headers: { "content-type": "application/json" } });
const answersWithPage = () =>
  new Response(`<title>${FAILURE}</title>`, { headers: { "content-type": "text/html" } });

const OUTCOMES = [
  ["succeeds", succeeds],
  ["is refused by the upstream", refuses],
  ["fails to decrypt", failsToDecrypt],
  ["gets an error inside the reply", reportsErrorInReply],
  ["gets a reply that isn't valid", breaksItsFormat],
  ["gets a web page", answersWithPage],
];

async function connect(provider, encryptionPublicKey) {
  await db.createProviderConnection({
    provider,
    authType: "apikey",
    name: "home",
    apiKey: "invented-key",
    isActive: true,
    providerSpecificData: { baseUrl: "https://home.invalid/v1", encryptionPublicKey },
  });
}

async function send(model, stream) {
  const body = { model, stream, messages: [{ role: "user", content: PROMPT }] };
  const response = await handleChat(
    new Request("http://localhost/v1/chat/completions", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    }),
  );
  const text = await response.text().catch((error) => error.message);
  return { status: response.status, text };
}

const filesIn = (dir) =>
  fs.existsSync(dir)
    ? fs
        .readdirSync(dir, { recursive: true, withFileTypes: true })
        .filter((entry) => entry.isFile())
        .map((entry) => path.join(entry.parentPath, entry.name))
    : [];

async function contentKept() {
  await vi.dynamicImportSettled();
  await flushRequestDetails();
  await requestTrace.flushTraces();
  const tables = adapter
    .all(`SELECT name FROM sqlite_master WHERE type = 'table'`)
    .map(({ name }) => name);
  expect(tables).toEqual(
    expect.arrayContaining(["requestDetails", "requestTraces", "usageHistory", "settings"]),
  );
  const found = (text) => [...new Set(text.match(CONTENT) ?? [])].sort();
  const rows = tables.map((name) => JSON.stringify(adapter.all(`SELECT * FROM "${name}"`)));
  return {
    database: found(rows.join("\n")),
    files: found(
      filesIn(logsFolder)
        .map((file) => fs.readFileSync(file, "utf8"))
        .join("\n"),
    ),
    output: found(printed.join("\n")),
  };
}

const NOTHING = { database: [], files: [], output: [] };
const savedDetails = async () => (await db.getRequestDetails()).details;

describe.each(UPSTREAMS)("a request to an encrypted %s endpoint", (_format, upstream) => {
  describe.each([
    ["streamed", true],
    ["not streamed", false],
  ])("%s", (_how, streamed) => {
    it.each(OUTCOMES)("that %s leaves no content behind", async (_outcome, answer) => {
      await connect(upstream.provider, KEY);
      providerFetch.mockImplementation(async () => answer(upstream, streamed));

      await send(`${upstream.provider}/m`, streamed);

      expect(providerFetch).toHaveBeenCalled();
      expect(await contentKept()).toEqual(NOTHING);
    });

    it("keeps its usage and says why its content is missing", async () => {
      await connect(upstream.provider, KEY);
      await db.updatePricing({
        [upstream.provider]: { m: { input: 1_000_000, output: 2_000_000 } },
      });
      providerFetch.mockImplementation(async () => succeeds(upstream, streamed));

      expect((await send(`${upstream.provider}/m`, streamed)).text).toContain(REPLY);
      await contentKept();

      expect(await savedDetails()).toEqual([
        expect.objectContaining({
          provider: upstream.provider,
          model: "m",
          status: "success",
          timestamp: expect.any(String),
          latency: { ttft: expect.any(Number), total: expect.any(Number) },
          tokens: expect.objectContaining({ prompt_tokens: 11, completion_tokens: 7 }),
          contentNotSaved: "encrypted-endpoint",
        }),
      ]);
      expect(adapter.all(`SELECT * FROM usageHistory`)).toEqual([
        expect.objectContaining({
          provider: upstream.provider,
          model: "m",
          promptTokens: 11,
          completionTokens: 7,
          cost: 25,
          timestamp: expect.any(String),
          status: "ok",
        }),
      ]);
    });
  });
});

it("a request the endpoint never answers leaves no content behind", async () => {
  await connect(CHAT.provider, KEY);
  providerFetch.mockRejectedValue(new Error("connection lost"));

  await settleUnderFakeClock(() => send(`${CHAT.provider}/m`, false));

  expect(await contentKept()).toEqual(NOTHING);
  expect(await savedDetails()).toEqual([
    expect.objectContaining({ status: "error", contentNotSaved: "encrypted-endpoint" }),
  ]);
});

it("a refused request still reaches the client with the endpoint's own error", async () => {
  await connect(CHAT.provider, KEY);
  providerFetch.mockImplementation(async () =>
    Response.json({ error: { message: FAILURE } }, { status: 429 }),
  );

  const { text } = await send(`${CHAT.provider}/m`, false);

  expect(text).toContain(FAILURE);
  expect(await contentKept()).toEqual(NOTHING);
  expect(await savedDetails()).toEqual([
    expect.objectContaining({ status: "error", response: { status: 429 } }),
  ]);
});

it("an unreadable key counts as encrypted", async () => {
  await connect(CHAT.provider, "not a key");
  providerFetch.mockImplementation(async () => succeeds(CHAT, false));

  await send(`${CHAT.provider}/m`, false);

  expect(await contentKept()).toEqual(NOTHING);
  expect(await savedDetails()).toEqual([
    expect.objectContaining({ contentNotSaved: "encrypted-endpoint" }),
  ]);
});

it("a combo whose endpoints all fail leaves no content behind", async () => {
  await connect(CHAT.provider, KEY);
  await connect(RESPONSES.provider, KEY);
  await db.createCombo({
    name: "private",
    models: [`${CHAT.provider}/m`, `${RESPONSES.provider}/m`],
  });
  providerFetch.mockImplementation(async () =>
    Response.json({ error: { message: FAILURE } }, { status: 429 }),
  );

  await send("private", false);

  expect(providerFetch.mock.calls.length).toBeGreaterThan(1);
  expect(await contentKept()).toEqual(NOTHING);
});

it("a combo that falls back to an endpoint with no key saves only that endpoint's request", async () => {
  await connect(CHAT.provider, KEY);
  await connect(RESPONSES.provider);
  await db.createCombo({
    name: "mixed",
    models: [`${CHAT.provider}/m`, `${RESPONSES.provider}/m`],
  });
  providerFetch
    .mockImplementationOnce(async () =>
      Response.json({ error: { message: FAILURE } }, { status: 429 }),
    )
    .mockImplementationOnce(async () => succeeds(RESPONSES, false));

  expect((await send("mixed", false)).text).toContain(REPLY);

  const { database, files, output } = await contentKept();
  expect(database).toEqual([PROMPT, REPLY]);
  expect(files).toEqual([PROMPT, REPLY]);
  expect(output).toEqual([]);
  const failed = (await savedDetails()).find(({ provider }) => provider === CHAT.provider);
  expect(JSON.stringify(failed)).not.toMatch(CONTENT);
});

describe.each([
  ["that tries its endpoints in turn", {}],
  ["that asks its endpoints at once", { fallbackStrategy: "fusion" }],
])("a combo %s", (_how, strategy) => {
  it("leaves no content behind when a reply breaks midway", async () => {
    await connect(CHAT.provider, KEY);
    await connect(CLAUDE.provider, KEY);
    const name = `breaking-${strategy.fallbackStrategy ?? "fallback"}`;
    await db.createCombo({ name, models: [`${CHAT.provider}/m`, `${CLAUDE.provider}/m`] });
    await db.updateSettings({ comboStrategies: { [name]: strategy } });
    providerFetch.mockImplementation(async () => failsToDecrypt(CHAT, true));

    await send(name, false);

    expect(providerFetch).toHaveBeenCalledTimes(2);
    expect(await contentKept()).toEqual(NOTHING);
  });
});

describe("a combo's own log lines hold no content", () => {
  const logged = [];
  const log = {
    info: (...args) => logged.push(args),
    warn: (...args) => logged.push(args),
  };
  const combo = { body: { messages: [] }, models: ["home/a", "home/b"], comboName: "c", log };

  beforeEach(() => {
    logged.length = 0;
  });

  it("when a stream can't be read ahead", async () => {
    const reply = new Response(CHAT.stream, SSE);
    vi.spyOn(reply.body, "getReader").mockImplementation(() => {
      throw new Error(FAILURE);
    });

    const response = await handleComboChat({ ...combo, handleSingleModel: async () => reply });

    expect(await response.text()).toBe("data: [DONE]\n\n");
    expect(JSON.stringify(logged)).toContain("empty-peek error on home/a");
    expect(JSON.stringify(logged)).not.toMatch(CONTENT);
  });

  it("when a panel model's reply isn't JSON", async () => {
    const response = await handleFusionChat({
      ...combo,
      handleSingleModel: async () => new Response(REPLY),
    });

    expect(response.status).toBe(503);
    expect(JSON.stringify(logged)).toContain("Panel home/a unparseable");
    expect(JSON.stringify(logged)).not.toMatch(CONTENT);
  });
});

it.each([undefined, null])("a save that names no account (%s) keeps no content", (account) => {
  const detail = {
    model: "m",
    status: "error",
    request: { messages: [{ role: "user", content: PROMPT }] },
    response: { content: REPLY, error: FAILURE, status: 502 },
  };

  const saved = requestDetailToSave(account, detail);

  expect(saved).toMatchObject({ model: "m", response: { status: 502 } });
  expect(saved.contentNotSaved).toBe(contentNotSaved(account));
  expect(saved.contentNotSaved).toBe("encrypted-endpoint");
  expect(JSON.stringify([saved, errorToSave(account, FAILURE)])).not.toMatch(CONTENT);
});

it("a failed connection test shows its error without keeping it", async () => {
  await connect(CHAT.provider, KEY);
  const [{ id }] = await db.getProviderConnections({ provider: CHAT.provider });
  vi.spyOn(globalThis, "fetch").mockRejectedValue(new Error(FAILURE));

  expect(await testSingleConnection(id)).toMatchObject({ valid: false, error: FAILURE });

  expect(await contentKept()).toEqual(NOTHING);
});

it.each([
  ["refused", async () => refuses()],
  ["cut off", async () => failsToDecrypt({ answer: FAILURE }, false)],
])("a %s request from the translator page prints no content", async (_how, answer) => {
  vi.stubEnv("ENABLE_TRANSLATOR", "true");
  await connect(CHAT.provider, KEY);
  providerFetch.mockImplementation(async () => {
    const response = await answer();
    return response.ok ? new Response(response.body, { status: 422 }) : response;
  });

  const response = await sendFromTranslator(
    new Request("http://localhost/api/translator/send", {
      method: "POST",
      body: JSON.stringify({ provider: CHAT.provider, model: "m", body: { messages: [] } }),
    }),
  );

  expect(await response.text()).toContain(FAILURE);
  expect(await contentKept()).toEqual(NOTHING);
});

it("a refused embeddings request leaves no content behind", async () => {
  await connect(CHAT.provider, KEY);
  vi.stubGlobal("fetch", async () =>
    Response.json({ error: { message: FAILURE } }, { status: 429 }),
  );

  const response = await handleEmbeddings(
    new Request("http://localhost/v1/embeddings", {
      method: "POST",
      body: JSON.stringify({ model: `${CHAT.provider}/m`, input: PROMPT }),
    }),
  );

  expect(await response.text()).toContain(FAILURE);
  const { database, files } = await contentKept();
  expect({ database, files }).toEqual({ database: [], files: [] });
});

describe.each([
  ["no key", undefined],
  ["a removed key", ""],
])("an endpoint with %s", (_key, encryptionPublicKey) => {
  it("has its requests saved in full", async () => {
    await connect(CHAT.provider, encryptionPublicKey);
    providerFetch.mockImplementation(async () => succeeds(CHAT, false));
    await send(`${CHAT.provider}/m`, false);
    providerFetch.mockImplementation(async () => refuses());
    await send(`${CHAT.provider}/m`, false);

    const { database, files } = await contentKept();
    expect(database).toEqual([FAILURE, PROMPT, REPLY]);
    expect(files).toEqual([FAILURE, PROMPT, REPLY]);
    for (const detail of await savedDetails()) {
      expect(detail).not.toHaveProperty("contentNotSaved");
    }
  });
});
