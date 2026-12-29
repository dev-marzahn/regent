import { describe, it, expect, afterEach, vi, beforeEach } from "vite-plus/test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { handleSttCore } from "open-sse/handlers/sttCore.js";
import { PROVIDER_MODELS } from "open-sse/config/providerModels.js";

vi.mock("@/lib/usageDb.js", async () =>
  (await import("./helpers/requestBackgroundWork.js")).usageDbWithoutStorage(),
);

const STTCFG = {
  baseUrl: "https://generativelanguage.googleapis.com/v1beta/models",
  authType: "apikey",
  authHeader: "key",
  format: "gemini-stt",
};
const CRED = { apiKey: "AIza-TEST" };
const LIVE_ID = "probe-live-capability-1";
const SETUP_COMPLETE = { setupComplete: {} };
const TURN_COMPLETE = { serverContent: { turnComplete: true } };

function mkFile() {
  return new File([new Uint8Array([1, 2, 3, 4])], "a.pcm", { type: "audio/pcm;rate=16000" });
}

function mkFormData(extra = {}) {
  const fd = new FormData();
  fd.set("file", mkFile());
  for (const [k, v] of Object.entries(extra)) fd.set(k, v);
  return fd;
}

class FakeWS {
  static instances = [];
  static CONNECTING = 0;
  static OPEN = 1;
  static CLOSING = 2;
  static CLOSED = 3;

  constructor(url, options) {
    this.url = url;
    this.options = options;
    this.sent = [];
    this.readyState = FakeWS.CONNECTING;
    this.closed = false;
    this.closeCalls = [];
    this._listeners = {};
    FakeWS.instances.push(this);
    queueMicrotask(() => {
      if (this.closed) return;
      this.readyState = FakeWS.OPEN;
      if (typeof this.onopen === "function") this.onopen({});
      (this._listeners.open || []).forEach((f) => f({}));
    });
  }

  addEventListener(type, fn) {
    (this._listeners[type] = this._listeners[type] || []).push(fn);
  }

  send(data) {
    this.sent.push(JSON.parse(data));
  }

  emit(obj) {
    const ev = { data: JSON.stringify(obj) };
    if (typeof this.onmessage === "function") this.onmessage(ev);
    (this._listeners.message || []).forEach((f) => f(ev));
  }

  emitClose(code = 1000) {
    this.closed = true;
    this.readyState = FakeWS.CLOSED;
    const ev = { code, reason: "" };
    if (typeof this.onclose === "function") this.onclose(ev);
    (this._listeners.close || []).forEach((f) => f(ev));
  }

  close(code, reason) {
    this.closed = true;
    this.readyState = FakeWS.CLOSED;
    this.closeCalls.push({ code: code ?? 1000, reason: reason ?? "" });
  }
}

function stubWs() {
  vi.stubGlobal("WebSocket", FakeWS);
}

function stubFetch(
  handler = () => {
    throw new Error("REST must not be used for live transport");
  },
) {
  const calls = [];
  vi.stubGlobal("fetch", async (url, opts) => {
    calls.push(String(url && url.url ? url.url : url));
    return handler(url, opts);
  });
  return calls;
}

function serverScript(instance, texts) {
  instance.emit(SETUP_COMPLETE);
  for (const t of texts) instance.emit({ serverContent: { inputTranscription: { text: t } } });
  instance.emit(TURN_COMPLETE);
}

async function until(predicate) {
  while (!predicate()) await new Promise((resolve) => setImmediate(resolve));
}

async function liveSession({
  model = LIVE_ID,
  formData = mkFormData(),
  transport = "gemini-live",
} = {}) {
  stubWs();
  const fetchCalls = stubFetch();
  const pending = handleSttCore({
    provider: "gemini",
    model,
    formData,
    credentials: CRED,
    sttConfig: STTCFG,
    transport,
  });
  await until(() => FakeWS.instances.length === 1 && FakeWS.instances[0].sent.length >= 1);
  return { pending, ws: FakeWS.instances[0], fetchCalls };
}

function registryLiveModelId() {
  return (PROVIDER_MODELS.gemini || []).find(
    (m) => m && m.kind === "stt" && m.transport === "gemini-live",
  )?.id;
}

function expectGatewayError(result) {
  expect(result.success).toBe(false);
  expect(typeof result.status).toBe("number");
  expect(result.status).toBeGreaterThanOrEqual(400);
  expect(result.status).toBeLessThanOrEqual(599);
}

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  FakeWS.instances.length = 0;
});

describe("Live transport dispatch", () => {
  it("a live-capability id without a transport marker falls to REST and fails cleanly", async () => {
    stubFetch(() => ({
      ok: false,
      status: 400,
      text: async () =>
        JSON.stringify({ error: { message: "live models require the streaming endpoint" } }),
    }));
    const result = await handleSttCore({
      provider: "gemini",
      model: LIVE_ID,
      formData: mkFormData(),
      credentials: CRED,
      sttConfig: STTCFG,
    });
    expect(result.success).toBe(false);
    expect(FakeWS.instances).toHaveLength(0);
  });

  it("the caller transport marker opens a WebSocket, never REST, and text is the accumulated deltas", async () => {
    const { pending, ws, fetchCalls } = await liveSession();
    serverScript(ws, ["hello ", "world"]);
    const result = await pending;
    expect(result.success).toBe(true);
    await expect(result.response.json()).resolves.toEqual({ text: "hello world" });
    expect(fetchCalls).toHaveLength(0);
  });

  it("the registry transport marker alone routes to the WebSocket path", async () => {
    stubWs();
    const fetchCalls = stubFetch();
    const pending = handleSttCore({
      provider: "gemini",
      model: registryLiveModelId(),
      formData: mkFormData(),
      credentials: CRED,
      sttConfig: STTCFG,
    });
    await until(() => FakeWS.instances.length === 1 && FakeWS.instances[0].sent.length >= 1);
    serverScript(FakeWS.instances[0], ["reg ", "live"]);
    const result = await pending;
    expect(result.success).toBe(true);
    await expect(result.response.json()).resolves.toEqual({ text: "reg live" });
    expect(fetchCalls).toHaveLength(0);
  });

  it("sends the setup frame first with the model id and audio only in later realtimeInput frames on the bidi endpoint", async () => {
    const { pending, ws, fetchCalls } = await liveSession();
    const setup = ws.sent[0];
    expect(setup.setup).toBeTruthy();
    expect(JSON.stringify(setup.setup)).toContain(LIVE_ID);
    expect(setup.realtimeInput).toBeUndefined();

    serverScript(ws, ["x"]);
    const result = await pending;
    expect(result.success).toBe(true);
    expect(fetchCalls).toHaveLength(0);

    const audioIdx = ws.sent.findIndex((f) => f.realtimeInput);
    expect(audioIdx).toBeGreaterThanOrEqual(1);
    const media = ws.sent[audioIdx].realtimeInput.audio;
    expect(media.mimeType).toBe("audio/pcm;rate=16000");
    expect(Buffer.from(media.data, "base64")).toEqual(Buffer.from([1, 2, 3, 4]));
    expect(ws.sent.at(-1)).toEqual({ realtimeInput: { audioStreamEnd: true } });

    const url = new URL(ws.url);
    expect(url.origin).toBe("wss://generativelanguage.googleapis.com");
    expect(url.pathname).toBe("/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContent");
    expect(url.search).toBe("");
    expect(ws.url).not.toContain(CRED.apiKey);
    expect(ws.options.headers).toEqual({ "x-goog-api-key": CRED.apiKey });
  });

  it("an ordinary gemini model still transcribes over REST generateContent", async () => {
    stubFetch(() => ({
      ok: true,
      status: 200,
      json: async () => ({ candidates: [{ content: { parts: [{ text: "hello rest" }] } }] }),
      text: async () => "",
    }));
    const result = await handleSttCore({
      provider: "gemini",
      model: "gemini-2.0-flash",
      formData: mkFormData(),
      credentials: CRED,
      sttConfig: STTCFG,
    });
    expect(result.success).toBe(true);
    await expect(result.response.json()).resolves.toEqual({ text: "hello rest" });
    expect(FakeWS.instances).toHaveLength(0);
  });
});

describe("Failure envelope", () => {
  const cases = [
    {
      name: "server error frame",
      form: {},
      drive: async (ws) => {
        ws.emit({ error: { code: "X", message: "Y" } });
      },
    },
    {
      name: "setup timeout with no server ack",
      form: { setup_timeout_ms: "5" },
      drive: async () => {
        await vi.advanceTimersByTimeAsync(5);
      },
    },
    {
      name: "turn timeout after setupComplete with no turnComplete",
      form: { turn_timeout_ms: "5" },
      drive: async (ws) => {
        ws.emit(SETUP_COMPLETE);
        await vi.advanceTimersByTimeAsync(5);
      },
    },
    {
      name: "close after whitespace-only transcription frames",
      form: {},
      drive: async (ws) => {
        ws.emit(SETUP_COMPLETE);
        ws.emit({ serverContent: { inputTranscription: { text: "   " } } });
        ws.emitClose(1000);
      },
    },
  ];

  it.each(cases)("$name yields the gateway error envelope", async ({ form, drive }) => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const { pending, ws } = await liveSession({ formData: mkFormData(form) });
    await drive(ws);
    expectGatewayError(await pending);
  });

  it("a tiny setup timeout does not fire before its bound", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const { pending } = await liveSession({ formData: mkFormData({ setup_timeout_ms: "50" }) });
    let settled = false;
    pending.then(() => {
      settled = true;
    });
    await vi.advanceTimersByTimeAsync(49);
    expect(settled).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expectGatewayError(await pending);
  });
});

describe("Setup frame knobs", () => {
  it.each([
    { field: "prompt", value: "Say it back" },
    { field: "system_instruction", value: "TRANSCRIBE-VERBATIM-OVERRIDE-42" },
  ])("client $field appears in the setup instruction", async ({ field, value }) => {
    const { pending, ws } = await liveSession({ formData: mkFormData({ [field]: value }) });
    expect(JSON.stringify(ws.sent[0])).toContain(value);
    serverScript(ws, ["ok"]);
    const result = await pending;
    expect(result.success).toBe(true);
  });

  it("response_format is client-only and never reaches the session setup", async () => {
    const { pending, ws } = await liveSession({
      formData: mkFormData({ response_format: "verbose_json" }),
    });
    expect(JSON.stringify(ws.sent[0])).not.toContain("response_format");
    serverScript(ws, ["a", "b"]);
    const result = await pending;
    expect(result.success).toBe(true);
  });
});

describe("Response shaping", () => {
  it("verbose_json adds {id,text} segments in arrival order with no timing fields", async () => {
    const { pending, ws } = await liveSession({
      formData: mkFormData({ response_format: "verbose_json" }),
    });
    serverScript(ws, ["hello ", "world"]);
    const result = await pending;
    const body = await result.response.json();
    expect(body.text).toBe("hello world");
    expect(body.segments).toEqual([
      { id: 0, text: "hello " },
      { id: 1, text: "world" },
    ]);
    expect("duration" in body).toBe(false);
  });

  it("the default format carries text only, no segments", async () => {
    const { pending, ws } = await liveSession();
    serverScript(ws, ["one", "two"]);
    const result = await pending;
    const body = await result.response.json();
    expect(Object.keys(body)).toEqual(["text"]);
  });
});

describe("Custom-model transport persistence via POST /api/models/custom", () => {
  let tempDir;
  const originalDataDir = process.env.DATA_DIR;

  beforeEach(() => {
    vi.resetModules();
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "9router-gemini-live-"));
    process.env.DATA_DIR = tempDir;
    delete global._dbAdapter;
  });

  afterEach(() => {
    global._dbAdapter?.instance?.close?.();
    delete global._dbAdapter;
    if (tempDir) fs.rmSync(tempDir, { recursive: true, force: true });
    if (originalDataDir === undefined) delete process.env.DATA_DIR;
    else process.env.DATA_DIR = originalDataDir;
  });

  async function postCustom(payload) {
    const { POST } = await import("@/app/api/models/custom/route.js");
    const res = await POST({ json: async () => payload });
    return res.json();
  }

  async function customRow(id) {
    const { getCustomModels } = await import("@/lib/db/repos/aliasRepo.js");
    return (await getCustomModels()).find((m) => m && m.providerAlias === "gemini" && m.id === id);
  }

  it("a whitelisted transport persists on the saved row", { timeout: 30000 }, async () => {
    const body = await postCustom({
      providerAlias: "gemini",
      id: "probe-custom-capability-9",
      type: "stt",
      transport: "gemini-live",
    });
    expect(body.success).toBe(true);
    const row = await customRow("probe-custom-capability-9");
    expect(row.type).toBe("stt");
    expect(row.transport).toBe("gemini-live");
  });

  it(
    "an unknown transport is silently dropped and the prior whitelisted transport survives a re-save",
    { timeout: 30000 },
    async () => {
      const first = await postCustom({
        providerAlias: "gemini",
        id: "probe-custom-capability-10",
        type: "stt",
        transport: "gemini-live",
      });
      expect(first.success).toBe(true);
      const second = await postCustom({
        providerAlias: "gemini",
        id: "probe-custom-capability-10",
        type: "stt",
        transport: "nope",
      });
      expect(second.success).toBe(true);
      const row = await customRow("probe-custom-capability-10");
      expect(row.transport).toBe("gemini-live");
    },
  );
});

describe("App-layer custom transport resolution (stt.js)", () => {
  it("a persisted custom gemini-live transport reaches WS dispatch through the real handleStt", async () => {
    const LOCALDB = "@/lib/localDb";
    const AUTH = "../../src/sse/services/auth.js";
    try {
      vi.resetModules();
      vi.doMock(LOCALDB, () => ({
        getSettings: async () => ({ requireApiKey: false }),
        getCustomModels: async () => [
          { providerAlias: "gemini", id: "probe-sttjs-1", type: "stt", transport: "gemini-live" },
        ],
      }));
      vi.doMock(AUTH, () => ({
        extractApiKey: () => null,
        isValidApiKey: async () => true,
        getProviderCredentials: async () => ({
          apiKey: "AIza-TEST",
          connectionId: "c1",
          connectionName: "t",
          providerSpecificData: {},
        }),
        markAccountUnavailable: async () => ({ shouldFallback: false }),
      }));
      const { handleStt } = await import("../../src/sse/handlers/stt.js");

      stubWs();
      const fetchCalls = stubFetch();
      const fd = mkFormData();
      fd.set("model", "gemini/probe-sttjs-1");

      const pending = handleStt({ formData: async () => fd });
      await vi.waitFor(() => expect(FakeWS.instances.length).toBe(1));
      const ws = FakeWS.instances[0];
      await vi.waitFor(() => expect(ws.sent.length).toBeGreaterThanOrEqual(1));
      serverScript(ws, ["hello ", "world"]);
      const res = await pending;
      expect(res.status).toBe(200);
      const body = await res.json();
      expect(body.text).toBe("hello world");
      expect(fetchCalls).toHaveLength(0);
    } finally {
      vi.doUnmock(LOCALDB);
      vi.doUnmock(AUTH);
    }
  });
});

describe("Lifecycle gates", () => {
  it("audio streaming waits for the server setup-complete reply", async () => {
    const { pending, ws } = await liveSession();
    expect(ws.sent.filter((f) => f.realtimeInput)).toHaveLength(0);
    ws.emit(SETUP_COMPLETE);
    await vi.waitFor(() => expect(ws.sent.some((f) => f.realtimeInput)).toBe(true));
    ws.emit(TURN_COMPLETE);
    await pending;
  });

  it("server turnComplete closes the WebSocket gracefully", async () => {
    const { pending, ws } = await liveSession();
    serverScript(ws, ["done"]);
    await pending;
    expect(ws.closeCalls.length).toBeGreaterThanOrEqual(1);
    expect(ws.closeCalls[0].code).toBe(1000);
  });

  it("whitespace-only transcription frames are not appended to the transcript", async () => {
    const { pending, ws } = await liveSession();
    ws.emit(SETUP_COMPLETE);
    ws.emit({ serverContent: { inputTranscription: { text: "   " } } });
    ws.emit({ serverContent: { inputTranscription: { text: "done" } } });
    ws.emit(TURN_COMPLETE);
    const result = await pending;
    const body = await result.response.json();
    expect(body.text).toBe("done");
  });
});
