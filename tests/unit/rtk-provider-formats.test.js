import { EventEmitter } from "node:events";
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from "vite-plus/test";
import { decodeMessage, parseConnectRPCFrame } from "../../open-sse/utils/cursorProtobuf.js";
import { openIsolatedDb } from "./helpers/libSharedDb.js";

const { sentBodies, fakeFetch } = vi.hoisted(() => {
  const sentBodies = [];
  const fakeFetch = async (_url, { body } = {}) => {
    sentBodies.push(body);
    return Response.json({ error: { message: "refused by the fake upstream" } }, { status: 400 });
  };
  return { sentBodies, fakeFetch };
});

vi.mock("../../open-sse/utils/proxyFetch.js", async (importOriginal) => ({
  ...(await importOriginal()),
  default: fakeFetch,
  proxyAwareFetch: fakeFetch,
}));

vi.mock("http2", () => {
  const request = () => {
    const stream = new EventEmitter();
    stream.destroy = () => {};
    stream.write = (body) => {
      sentBodies.push(body);
      queueMicrotask(() => {
        stream.emit("response", { ":status": 400 });
        stream.emit("end");
      });
    };
    return stream;
  };
  const connect = () => Object.assign(new EventEmitter(), { request, close() {} });
  return { default: { connect }, connect };
});

const PACKAGE_COUNT = 400;
const LAST_LINE = "    Finished dev [unoptimized] target(s) in 12.3s";
const TOOL_OUTPUT = [
  ...Array.from({ length: PACKAGE_COUNT }, (_, n) => `   Compiling crate_${n} v0.1.${n}`),
  LAST_LINE,
].join("\n");

const API_KEY = { authType: "apikey", apiKey: "fake-key" };
const SIGN_IN = { authType: "oauth", accessToken: "fake-token" };
const CURSOR_SIGN_IN = { ...SIGN_IN, providerSpecificData: { machineId: "a".repeat(64) } };
const GOOGLE_SIGN_IN = { ...SIGN_IN, projectId: "fake-project" };

const ACCOUNTS = {
  claude: SIGN_IN,
  codex: SIGN_IN,
  cursor: CURSOR_SIGN_IN,
  kiro: SIGN_IN,
  gemini: API_KEY,
  "gemini-cli": GOOGLE_SIGN_IN,
  antigravity: GOOGLE_SIGN_IN,
  vertex: API_KEY,
  "google-ai-plan": GOOGLE_SIGN_IN,
  deepseek: API_KEY,
  ollama: API_KEY,
};

const PROVIDERS = [
  { name: "Claude Code", model: "cc/claude-opus-4-7" },
  { name: "OpenAI Codex", model: "cx/gpt-5.4" },
  { name: "Cursor", model: "cu/claude-4.5-sonnet" },
  { name: "Kiro", model: "kr/claude-sonnet-4.5" },
  { name: "Gemini", model: "gemini/gemini-2.5-flash" },
  { name: "Gemini CLI", model: "gc/gemini-2.5-flash" },
  { name: "Antigravity", model: "ag/gemini-3.8-flash" },
  { name: "Claude on Antigravity", model: "ag/claude-sonnet-4-6" },
  { name: "Vertex", model: "vertex/gemini-2.5-flash" },
  { name: "Google AI plan", model: "gaip/gemini-4-neon" },
  { name: "DeepSeek", model: "deepseek/deepseek-chat" },
  { name: "Ollama Cloud", model: "ollama/gpt-oss:120b" },
];

let database;
let regentKey;
let postChat;

beforeAll(async () => {
  database = await openIsolatedDb("regent-rtk-formats-");
  regentKey = (await database.db.createApiKey("rtk", "machine-fixture")).key;
  for (const [provider, account] of Object.entries(ACCOUNTS)) {
    await database.db.createProviderConnection({ provider, name: provider, ...account });
  }
  ({ POST: postChat } = await import("../../src/app/api/v1/chat/completions/route.js"));
});

afterAll(async () => {
  const { settleRequestBackgroundWork } = await import("./helpers/requestBackgroundWork.js");
  await settleRequestBackgroundWork();
  database.close();
});

beforeEach(() => {
  sentBodies.length = 0;
  vi.stubGlobal("fetch", fakeFetch);
});

afterEach(() => vi.unstubAllGlobals());

const bashCall = { name: "Bash", arguments: JSON.stringify({ command: "cargo build" }) };
const bashTool = {
  name: "Bash",
  description: "Run a command",
  parameters: { type: "object", properties: { command: { type: "string" } } },
};

function chatRequest(model) {
  return new Request("http://localhost/v1/chat/completions", {
    method: "POST",
    headers: { "content-type": "application/json", authorization: `Bearer ${regentKey}` },
    body: JSON.stringify({
      model,
      stream: false,
      tools: [{ type: "function", function: bashTool }],
      messages: [
        { role: "user", content: "build it" },
        {
          role: "assistant",
          content: null,
          tool_calls: [{ id: "call_1", type: "function", function: bashCall }],
        },
        { role: "tool", tool_call_id: "call_1", content: TOOL_OUTPUT },
        { role: "user", content: "summarize" },
      ],
    }),
  });
}

function textsInJson(body) {
  const texts = [];
  JSON.parse(body, (_key, value) => {
    if (typeof value === "string") texts.push(value);
    return value;
  });
  return texts;
}

function textsInCursorHistory(frame) {
  const nested = (message, field) => decodeMessage(message.get(field)[0].value);
  const run = nested(decodeMessage(parseConnectRPCFrame(frame).payload), 1);
  const userAction = nested(nested(run, 2), 1);
  return nested(userAction, 7)
    .get(1)
    .map(({ value }) => Buffer.from(value).toString("utf8"));
}

async function toolOutputReachingUpstream({ model, rtkEnabled }) {
  await database.db.updateSettings({ rtkEnabled });
  await postChat(chatRequest(model));
  expect(sentBodies).toHaveLength(1);
  const [body] = sentBodies;
  const texts = typeof body === "string" ? textsInJson(body) : textsInCursorHistory(body);
  return texts.find((text) => text.includes(LAST_LINE.trim()));
}

it.each(PROVIDERS)("RTK shrinks a large tool output sent to $name", async ({ model }) => {
  const sent = await toolOutputReachingUpstream({ model, rtkEnabled: true });
  expect(sent.length).toBeLessThan(TOOL_OUTPUT.length / 2);
  expect(sent).toContain(`Compiled ${PACKAGE_COUNT} packages`);
});

it.each(PROVIDERS)("$name gets the whole tool output with RTK off", async ({ model }) => {
  const sent = await toolOutputReachingUpstream({ model, rtkEnabled: false });
  expect(sent).toContain(TOOL_OUTPUT);
});
