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
import { generateKeyPair, openRequest, SEALED_REQUEST_TYPE } from "../../sealed-server/protocol.js";
import { settleUnderFakeClock } from "./helpers/fakeClock.js";

const providerFetch = vi.fn();
vi.mock("../../open-sse/utils/proxyFetch.js", async (importActual) => ({
  ...(await importActual()),
  proxyAwareFetch: (...args) => fetchFromEndpoint(...args),
}));

async function fetchFromEndpoint(url, options) {
  if (options.headers["content-type"] !== SEALED_REQUEST_TYPE) return providerFetch(url, options);
  const { sealResponse } = await openRequest(privateKey, options.body);
  return sealResponse(await providerFetch(url, options));
}

const PROMPT = "MARKER-prompt";
const REPLY = "MARKER-reply";
const FAILURE = "MARKER-failure";
const CONTENT = /MARKER-\w+/g;
const USAGE = { prompt_tokens: 11, completion_tokens: 7, total_tokens: 18 };
const { publicKey: KEY, privateKey } = await generateKeyPair();

const folder = fs.mkdtempSync(path.join(os.tmpdir(), "regent-encrypted-endpoint-"));
const logsFolder = path.join(folder, "request-logs");
const printed = [];
let db,
  handleChat,
  handleEmbeddings,
  encryptionRulesFor,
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
  ({ encryptionRulesFor } = await import("../../src/sse/services/encryptedCombo.js"));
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

async function send(model, stream, content = PROMPT) {
  const body = { model, stream, messages: [{ role: "user", content }] };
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
  providerFetch.mockRejectedValue(new Error(FAILURE));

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

const ENCRYPTED = `${CHAT.provider}/m`;
const OTHER_ENCRYPTED = `${CHAT.provider}/n`;
const NO_KEY = `${RESPONSES.provider}/m`;
const NO_KEY_VISION = `${RESPONSES.provider}/gpt-4o`;
const ENCRYPTED_VISION = `${CHAT.provider}/gpt-4o`;
const ROUTER = "ollama/clef-flash";
const PHOTO = [
  { type: "text", text: PROMPT },
  { type: "image_url", image_url: { url: "data:image/png;base64,iVBORw0KGgo=" } },
];
const visionFallback = (model) => ({ vision: { enabled: true, models: [model] } });
const isRateLimited = () => Response.json({ error: { message: FAILURE } }, { status: 429 });

async function saveCombo(name, models, strategy = {}) {
  if (!(await db.getComboByName(name))) await db.createCombo({ name, models });
  const { comboStrategies } = await db.getSettings();
  await db.updateSettings({ comboStrategies: { ...comboStrategies, [name]: strategy } });
}

function answerFrom(encrypted, noKey) {
  providerFetch.mockImplementation(async (url) =>
    String(url).endsWith("/responses") ? noKey() : encrypted(),
  );
}

const MIXED_REQUESTS = [
  [
    "falls back to an endpoint with no key",
    async (streamed, noKey) => {
      await saveCombo("mixed", [ENCRYPTED, NO_KEY]);
      answerFrom(isRateLimited, noKey);
      return send("mixed", streamed);
    },
  ],
  [
    "falls back to an endpoint with no key from a combo inside the combo",
    async (streamed, noKey) => {
      await saveCombo("inner", [ENCRYPTED]);
      await saveCombo("outer", ["inner", NO_KEY]);
      answerFrom(isRateLimited, noKey);
      return send("outer", streamed);
    },
  ],
  [
    "is judged by an endpoint with no key",
    async (streamed, noKey) => {
      const strategy = { fallbackStrategy: "fusion", judgeModel: NO_KEY };
      await saveCombo("judged", [ENCRYPTED, OTHER_ENCRYPTED], strategy);
      answerFrom(() => succeeds(CHAT, false), noKey);
      return send("judged", streamed);
    },
  ],
  [
    "goes to an endpoint with no key whose vision fallback is encrypted",
    async (streamed, noKey) => {
      await db.updateSettings({ capacityAdapter: visionFallback(ENCRYPTED_VISION) });
      answerFrom(isRateLimited, noKey);
      return send(NO_KEY, streamed, PHOTO);
    },
  ],
];

describe.each(MIXED_REQUESTS)("a request that may be encrypted and %s", (_what, request) => {
  beforeEach(async () => {
    await connect(CHAT.provider, KEY);
    await connect(RESPONSES.provider);
  });

  const detailsWithNoKey = async () =>
    (await savedDetails()).filter(({ provider }) => provider === RESPONSES.provider);

  it.each(OUTCOMES)("leaves no content behind when that one %s", async (_outcome, answer) => {
    await request(true, () => answer(RESPONSES, true));

    expect(providerFetch.mock.calls.map(([url]) => String(url))).toContainEqual(
      expect.stringMatching(/\/responses$/),
    );
    expect(await contentKept()).toEqual(NOTHING);
    for (const detail of await detailsWithNoKey()) {
      expect(detail.contentNotSaved).toBe("encrypted-combo");
    }
  });

  it.each([true, false])("keeps its usage (streamed: %s)", async (streamed) => {
    const { text } = await request(streamed, () => succeeds(RESPONSES, streamed));

    expect(text).toContain(REPLY);
    expect(await contentKept()).toEqual(NOTHING);
    expect(await detailsWithNoKey()).toEqual([
      expect.objectContaining({
        status: "success",
        tokens: expect.objectContaining({ prompt_tokens: 11, completion_tokens: 7 }),
        contentNotSaved: "encrypted-combo",
      }),
    ]);
    const usage = adapter.all(`SELECT * FROM usageHistory WHERE provider = ?`, [
      RESPONSES.provider,
    ]);
    expect(usage).toEqual([
      expect.objectContaining({ promptTokens: 11, completionTokens: 7, status: "ok" }),
    ]);
  });
});

describe('a "Smart" combo of encrypted endpoints whose router has no key', () => {
  beforeEach(async () => {
    await connect(CHAT.provider, KEY);
    await connect("ollama");
    await saveCombo("smart", [ENCRYPTED, OTHER_ENCRYPTED], {
      fallbackStrategy: "smart",
      smartPolicy: "per-turn",
      routerModel: ROUTER,
    });
    providerFetch.mockImplementation(async () => succeeds(CHAT, false));
  });

  afterEach(() => vi.unstubAllGlobals());

  it("keeps the router's usage but no content", async () => {
    const route = { choice: OTHER_ENCRYPTED, confidence: 0.9, reason: REPLY };
    const router = vi.fn(async () =>
      Response.json({ answers: { route }, usage: { input_tokens: 5, output_tokens: 1 } }),
    );
    vi.stubGlobal("fetch", router);

    expect((await send("smart", false)).text).toContain(REPLY);

    expect(router.mock.calls[0][1].body).toContain(PROMPT);
    expect(await contentKept()).toEqual(NOTHING);
    expect(adapter.all(`SELECT * FROM usageHistory WHERE provider = 'ollama'`)).toEqual([
      expect.objectContaining({ promptTokens: 5, completionTokens: 1 }),
    ]);
  });

  it.each([
    ["is refused", async () => refuses()],
    ["never answers", () => Promise.reject(new Error(FAILURE))],
  ])("keeps no error text when the router %s", async (_how, answer) => {
    const router = vi.fn(answer);
    vi.stubGlobal("fetch", router);

    await send("smart", false);

    expect(router).toHaveBeenCalled();
    expect(await contentKept()).toEqual(NOTHING);
  });
});

const file = (type, data) => ({ type: "file", file: { file_data: `data:${type};base64,${data}` } });
const DEFAULT_FALLBACK = "the default fallback";
const BY_DEFAULT = {};
const PDF_FALLBACK = { pdf: { enabled: true, models: [`${CLAUDE.provider}/claude-opus-5.5`] } };
const MEDIA = [
  ["an image", PHOTO[1], BY_DEFAULT, DEFAULT_FALLBACK],
  [
    "audio",
    { type: "input_audio", input_audio: { data: "UklGRg==", format: "wav" } },
    BY_DEFAULT,
    DEFAULT_FALLBACK,
  ],
  ["a video", file("video/mp4", "AAAA"), BY_DEFAULT, DEFAULT_FALLBACK],
  ["a PDF", file("application/pdf", "JVBERg=="), PDF_FALLBACK, CLAUDE.provider],
];

describe("the vision, PDF, audio and video fallbacks", () => {
  const isDefaultFallback = (url) => new URL(url).hostname === "opencode.ai";
  const called = () =>
    providerFetch.mock.calls.map(([url, { headers, body }]) => {
      if (isDefaultFallback(url)) return DEFAULT_FALLBACK;
      if (headers["content-type"] === SEALED_REQUEST_TYPE) return "encrypted";
      return String(url).endsWith("/messages") ? CLAUDE.provider : JSON.parse(body).model;
    });
  const useFallbacks = (fallbacks) => db.updateSettings({ capacityAdapter: fallbacks });
  const answerInItsFormat = async (url) => {
    const { pathname } = new URL(url);
    if (isDefaultFallback(url)) return succeeds(CHAT, true);
    if (pathname.endsWith("/responses")) return succeeds(RESPONSES, false);
    return succeeds(pathname.endsWith("/messages") ? CLAUDE : CHAT, false);
  };

  beforeEach(async () => {
    await connect(CHAT.provider, KEY);
    await connect(RESPONSES.provider);
    await connect(CLAUDE.provider);
    await db.updateSettings({ capacityAdapter: undefined });
    providerFetch.mockReset();
    providerFetch.mockImplementation(answerInItsFormat);
  });

  afterEach(contentKept);
  afterEach(() => vi.useRealTimers());

  describe.each(MEDIA)("for a chat with %s", (_kind, block, fallbacks, fallback) => {
    const content = [PHOTO[0], block];

    beforeEach(async () => {
      if (fallbacks !== BY_DEFAULT) await useFallbacks(fallbacks);
    });

    it("are not used for an encrypted endpoint", async () => {
      expect((await send(ENCRYPTED, false, content)).text).toContain(REPLY);

      expect(called()).toEqual(["encrypted"]);
      expect(await contentKept()).toEqual(NOTHING);
    });

    it("are used for an endpoint with no key", async () => {
      expect((await send(NO_KEY, false, content)).text).toContain(REPLY);

      expect(called()).toEqual([fallback]);
    });
  });

  it.each([
    ["answers", () => succeeds(CHAT, false)],
    ["refuses", refuses],
  ])("change nothing for the client when the encrypted endpoint %s", async (_how, answer) => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const fallbackReply = { stream: CHAT.stream.replaceAll(REPLY, "the fallback's reply") };
    providerFetch.mockImplementation(async (url) =>
      isDefaultFallback(url) ? succeeds(fallbackReply, true) : answer(),
    );
    const withFallbacks = await send(ENCRYPTED, false, PHOTO);
    expect(called()).toEqual(["encrypted"]);
    const off = { enabled: false, models: [] };
    await useFallbacks({ vision: off, pdf: off, audioInput: off, videoInput: off });

    expect(await send(ENCRYPTED, false, PHOTO)).toEqual(withFallbacks);
  });

  it.each([
    ["a step", "fallback-step", [NO_KEY, ENCRYPTED], {}, ["m"]],
    ["a step beside a combo", "fallback-beside", ["no-key-steps", ENCRYPTED], {}, ["m"]],
    ["a step of a combo inside it", "fallback-inside", [NO_KEY, "fallback-step"], {}, ["m"]],
    [
      'the "Ask all" judge',
      "fallback-judge",
      ["no-key-steps", `${RESPONSES.provider}/n`],
      { fallbackStrategy: "fusion", judgeModel: ENCRYPTED },
      ["encrypted", "m", "n"],
    ],
    [
      'the "Smart" router',
      "fallback-router",
      [NO_KEY, `${RESPONSES.provider}/n`],
      { fallbackStrategy: "smart", routerModel: ENCRYPTED },
      ["m"],
    ],
  ])(
    "are not used for a combo with an encrypted endpoint as %s",
    async (_where, name, steps, strategy, expected) => {
      await saveCombo("no-key-steps", [NO_KEY]);
      await saveCombo("fallback-step", [NO_KEY, ENCRYPTED]);
      await saveCombo(name, steps, strategy);

      expect((await send(name, false, PHOTO)).text).toContain(REPLY);

      expect(called().sort()).toEqual(expected);
      expect(await contentKept()).toEqual(NOTHING);
    },
  );

  it("are used for a combo with no encrypted endpoint", async () => {
    await saveCombo("no-key-steps", [NO_KEY]);

    expect((await send("no-key-steps", false, PHOTO)).text).toContain(REPLY);

    expect(called()).toEqual([DEFAULT_FALLBACK]);
  });

  it("still include a model that is itself encrypted", async () => {
    await connect("openai-compatible-chat-second", KEY);
    const encryptedFallback = "openai-compatible-chat-second/gpt-4o";
    await useFallbacks({ vision: { enabled: true, models: [NO_KEY_VISION, encryptedFallback] } });

    expect((await send(ENCRYPTED, false, PHOTO)).text).toContain(REPLY);

    expect(called()).toEqual(["encrypted"]);
    expect(await contentKept()).toEqual(NOTHING);
    expect(await savedDetails()).toEqual([
      expect.objectContaining({ provider: "openai-compatible-chat-second", model: "gpt-4o" }),
    ]);
  });

  it("are not used when the encrypted endpoints can't be read", async () => {
    const read = adapter.all.bind(adapter);
    vi.spyOn(adapter, "all").mockImplementation((sql, params) => {
      if (sql.includes("UNION ALL")) throw new Error("database is locked");
      return read(sql, params);
    });

    expect((await send(NO_KEY, false, PHOTO)).text).toContain(REPLY);

    expect(called()).toEqual(["m"]);
    expect(await contentKept()).toEqual(NOTHING);
  });
});

it("a built-in provider in an encrypted combo prints none of its error text", async () => {
  await connect(CHAT.provider, KEY);
  await connect("codex");
  await saveCombo("with-codex", ["codex/gpt-5.5", ENCRYPTED]);
  const error = { code: "model_at_capacity", message: `Selected model is at capacity ${FAILURE}` };
  providerFetch
    .mockImplementationOnce(
      async () =>
        new Response(
          `event: response.failed\n${event({ type: "response.failed", response: { error } })}`,
          SSE,
        ),
    )
    .mockImplementation(async () => succeeds(CHAT, false));

  const { text } = await settleUnderFakeClock(() => send("with-codex", false));

  expect(text).toContain(REPLY);
  expect(await contentKept()).toEqual(NOTHING);
  const [codex] = await db.getProviderConnections({ provider: "codex" });
  expect(codex).toMatchObject({
    testStatus: "unavailable",
    lastError: "Error text not saved: the combo has an encrypted endpoint",
  });
});

it("a combo with no encrypted endpoint is saved in full", async () => {
  await connect(RESPONSES.provider);
  await connect(CLAUDE.provider);
  await saveCombo("open", [NO_KEY, `${CLAUDE.provider}/m`]);
  providerFetch
    .mockImplementationOnce(async () => isRateLimited())
    .mockImplementation(async () => succeeds(CLAUDE, false));

  expect((await send("open", false)).text).toContain(REPLY);

  const { database, files } = await contentKept();
  expect(database).toEqual([FAILURE, PROMPT, REPLY]);
  expect(files).toEqual([FAILURE, PROMPT, REPLY]);
  for (const detail of await savedDetails()) {
    expect(detail).not.toHaveProperty("contentNotSaved");
  }
});

describe("whether a request may reach an encrypted endpoint", () => {
  const mayReach = (requested, settings = {}, requiredCapabilities = new Set()) =>
    encryptionRulesFor(requested, { settings, requiredCapabilities, keyAccess: null }).then(
      ({ inEncryptedCombo }) => inEncryptedCombo,
    );

  beforeEach(async () => {
    await connect(CHAT.provider, KEY);
    await connect(RESPONSES.provider);
    await saveCombo("open-steps", [NO_KEY, NO_KEY_VISION]);
    await saveCombo("encrypted-step", [NO_KEY, ENCRYPTED]);
    await saveCombo("encrypted-inside", [NO_KEY, "encrypted-step"]);
    await saveCombo("loop-a", ["loop-b", NO_KEY]);
    await saveCombo("loop-b", ["loop-a"]);
  });

  const strategy = (entry) => ({ comboStrategies: { "open-steps": entry } });

  it.each([
    ["a step", "encrypted-step", {}, true],
    ["a step of a combo inside the combo", "encrypted-inside", {}, true],
    [
      'the "Ask all" judge',
      "open-steps",
      strategy({ fallbackStrategy: "fusion", judgeModel: ENCRYPTED }),
      true,
    ],
    [
      'an "Ask all" judge that is a combo',
      "open-steps",
      strategy({ fallbackStrategy: "fusion", judgeModel: "encrypted-step" }),
      true,
    ],
    [
      'the "Smart" router',
      "open-steps",
      strategy({ fallbackStrategy: "smart", routerModel: ENCRYPTED }),
      true,
    ],
    [
      'an "Ask all" judge stored with spaces around it',
      "open-steps",
      strategy({ fallbackStrategy: "fusion", judgeModel: ` ${ENCRYPTED} ` }),
      true,
    ],
    [
      'a "Smart" router stored with spaces around it',
      "open-steps",
      strategy({ fallbackStrategy: "smart", routerModel: ` ${ENCRYPTED} ` }),
      true,
    ],
    [
      "a judge left over from another strategy",
      "open-steps",
      strategy({ fallbackStrategy: "fallback", judgeModel: ENCRYPTED }),
      false,
    ],
    ["no step", "open-steps", {}, false],
    ["no step of combos that contain each other", "loop-a", {}, false],
  ])("counts %s", async (_what, requested, settings, expected) => {
    expect(await mayReach(requested, settings)).toBe(expected);
  });

  it("counts a vision fallback only for a request that needs it", async () => {
    const settings = { capacityAdapter: visionFallback(ENCRYPTED_VISION) };

    expect(await mayReach(NO_KEY, settings, new Set(["vision"]))).toBe(true);
    expect(await mayReach(NO_KEY, settings)).toBe(false);
  });

  it("counts an encrypted endpoint that has no account", async () => {
    const node = await db.createProviderNode({
      type: "openai-compatible",
      name: "away",
      prefix: "away",
      apiType: "chat",
      baseUrl: "https://away.invalid/v1",
    });
    await db.updateProviderNode(node.id, { encryptionPublicKey: KEY });

    expect(await mayReach("away/m")).toBe(true);
  });

  it("assumes so when the endpoints can't be read", async () => {
    vi.spyOn(adapter, "all").mockImplementation(() => {
      throw new Error("database is locked");
    });

    expect(await mayReach(NO_KEY)).toBe(true);
  });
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
  ["refused", async () => refuses(), FAILURE],
  ["cut off", async () => failsToDecrypt({ answer: FAILURE }, false), "changed or cut short"],
])("a %s request from the translator page prints no content", async (_how, answer, shown) => {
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

  expect(await response.text()).toContain(shown);
  expect(await contentKept()).toEqual(NOTHING);
});

it.each([
  ["refused", async () => refuses()],
  [
    "unanswered",
    async () => {
      throw new Error(FAILURE);
    },
  ],
])("a %s embeddings request leaves no content behind", async (_how, answer) => {
  await connect(CHAT.provider, KEY);
  vi.stubGlobal("fetch", answer);

  const response = await handleEmbeddings(
    new Request("http://localhost/v1/embeddings", {
      method: "POST",
      body: JSON.stringify({ model: `${CHAT.provider}/m`, input: PROMPT }),
    }),
  );

  expect(await response.text()).toContain(FAILURE);
  expect(await contentKept()).toEqual(NOTHING);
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
