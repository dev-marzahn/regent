import { EventEmitter } from "node:events";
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
const lastLine = (profile) => `Finished ${profile} [unoptimized] target(s) in 12.3s`;
const buildLog = (profile) =>
  [
    ...Array.from({ length: PACKAGE_COUNT }, (_, n) => `   Compiling crate_${n} v0.1.${n}`),
    `    ${lastLine(profile)}`,
  ].join("\n");
const TOOL_OUTPUT = buildLog("dev");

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
  groq: API_KEY,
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
  { name: "Groq", model: "groq/llama-3.3-70b-versatile" },
  { name: "Ollama Cloud", model: "ollama/gpt-oss:120b" },
];

let database;
let regentKey;
let postChat;
let postMessages;

beforeAll(async () => {
  database = await openIsolatedDb("regent-rtk-formats-");
  regentKey = (await database.db.createApiKey("rtk", "machine-fixture")).key;
  for (const [provider, account] of Object.entries(ACCOUNTS)) {
    await database.db.createProviderConnection({ provider, name: provider, ...account });
  }
  ({ POST: postChat } = await import("../../src/app/api/v1/chat/completions/route.js"));
  ({ POST: postMessages } = await import("../../src/app/api/v1/messages/route.js"));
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

const SCHEMA = { type: "object", properties: { command: { type: "string" } } };
const BASH_CALL = { id: "call_1", name: "Bash", input: { command: "cargo build" } };

const chatClient = {
  post: (request) => postChat(request),
  url: "http://localhost/v1/chat/completions",
  tool: (name) => ({ type: "function", function: { name, parameters: SCHEMA } }),
  turns: ({ id, name, input, output }) => [
    {
      role: "assistant",
      content: null,
      tool_calls: [{ id, type: "function", function: { name, arguments: JSON.stringify(input) } }],
    },
    { role: "tool", tool_call_id: id, content: output },
  ],
};

const nestedCustomCall = ({ name, input }) => ({ custom: { name, input: JSON.stringify(input) } });
const customToolClient = (callFields) => ({
  ...chatClient,
  tool: (name) => ({ type: "custom", custom: { name } }),
  turns: ({ id, output, ...call }) => [
    { role: "assistant", content: null, tool_calls: [{ id, type: "custom", ...callFields(call) }] },
    { role: "tool", tool_call_id: id, content: output },
  ],
});

const claudeClient = (resultContent) => ({
  post: (request) => postMessages(request),
  url: "http://localhost/v1/messages",
  tool: (name) => ({ name, input_schema: SCHEMA }),
  turns: ({ id, name, input, output, failed }) => [
    { role: "assistant", content: [{ type: "tool_use", id, name, input }] },
    {
      role: "user",
      content: [
        {
          type: "tool_result",
          tool_use_id: id,
          content: resultContent(output),
          ...(failed && { is_error: true }),
        },
      ],
    },
  ],
});
const claudeClientSendingText = claudeClient((text) => text);
const claudeClientSendingBlocks = claudeClient((text) => [{ type: "text", text }]);

function send({ client, model, calls, tools = ["Bash"] }) {
  return client.post(
    new Request(client.url, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${regentKey}` },
      body: JSON.stringify({
        model,
        stream: false,
        max_tokens: 1000,
        tools: tools.map(client.tool),
        messages: [
          { role: "user", content: "build it" },
          ...calls.flatMap(client.turns),
          { role: "user", content: "summarize" },
        ],
      }),
    }),
  );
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

function textEndingIn(profile, body) {
  const texts = typeof body === "string" ? textsInJson(body) : textsInCursorHistory(body);
  return texts.find((text) => text.includes(lastLine(profile)));
}

async function toolOutputReachingUpstream({ model, rtkEnabled }) {
  await database.db.updateSettings({ rtkEnabled });
  await send({ client: chatClient, model, calls: [{ ...BASH_CALL, output: TOOL_OUTPUT }] });
  expect(sentBodies).toHaveLength(1);
  return textEndingIn("dev", sentBodies[0]);
}

function expectShrunk(sent) {
  expect(sent.length).toBeLessThan(TOOL_OUTPUT.length / 2);
  expect(sent).toContain(`Compiled ${PACKAGE_COUNT} packages`);
}

it.each(PROVIDERS)("RTK shrinks a large tool output sent to $name", async ({ model }) => {
  expectShrunk(await toolOutputReachingUpstream({ model, rtkEnabled: true }));
});

it.each(PROVIDERS)("$name gets the whole tool output with RTK off", async ({ model }) => {
  const sent = await toolOutputReachingUpstream({ model, rtkEnabled: false });
  expect(sent).toContain(TOOL_OUTPUT);
});

const PASSED = { ...BASH_CALL, id: "call_passed", output: buildLog("passed") };
const FAILED = { ...BASH_CALL, id: "call_failed", output: buildLog("failed"), failed: true };
const readWith = (name) => ({ id: "call_read", name, input: {}, output: buildLog("read") });
const LONG_READ_NAME = `mcp__${"files".repeat(28)}__read_file`;

describe.each([
  { sender: "a chat client", client: chatClient, calls: [PASSED] },
  {
    sender: "a Claude client sending text",
    client: claudeClientSendingText,
    calls: [FAILED, PASSED],
  },
  {
    sender: "a Claude client sending text blocks",
    client: claudeClientSendingBlocks,
    calls: [PASSED, FAILED],
  },
])("RTK on a conversation from $sender", ({ client, calls }) => {
  describe.each([
    { kind: "short", readName: "Read" },
    { kind: "long", readName: LONG_READ_NAME },
  ])("with a file read under a $kind name", ({ readName }) => {
    it.each(PROVIDERS)(
      "shrinks only the command that passed for $name, with the read tool declared or not",
      async ({ model }) => {
        await database.db.updateSettings({ rtkEnabled: true });
        const history = [readWith(readName), ...calls];
        await send({ client, model, calls: history, tools: ["Bash", readName] });
        await send({ client, model, calls: history });

        expect(sentBodies).toHaveLength(2);
        for (const body of sentBodies) {
          expect(textEndingIn("read", body)).toContain(buildLog("read"));
          if (calls.includes(FAILED)) {
            expect(textEndingIn("failed", body)).toContain(buildLog("failed"));
          }
          expectShrunk(textEndingIn("passed", body));
        }
      },
    );
  });
});

const SHRUNK_IN_THE_CHAT_SHAPE = PROVIDERS.filter(({ name }) =>
  ["Cursor", "DeepSeek", "Groq"].includes(name),
);

describe.each(SHRUNK_IN_THE_CHAT_SHAPE)("earlier custom tool calls sent to $name", ({ model }) => {
  it.each([
    { kind: "short", readName: "Read" },
    { kind: "long", readName: LONG_READ_NAME },
  ])("keep a file read under a $kind name whole and shrink a command", async ({ readName }) => {
    await database.db.updateSettings({ rtkEnabled: true });
    const client = customToolClient(nestedCustomCall);
    const calls = [readWith(readName), PASSED];
    await send({ client, model, calls, tools: ["Bash", readName] });

    expect(sentBodies).toHaveLength(1);
    expect(textEndingIn("read", sentBodies[0])).toContain(buildLog("read"));
    expectShrunk(textEndingIn("passed", sentBodies[0]));
  });

  it.each([
    { flaw: "no custom field", fields: {} },
    { flaw: "a null custom field", fields: { custom: null } },
    { flaw: "no name", fields: { custom: { input: "cargo build" } } },
    { flaw: "a name that is not text", fields: { custom: { name: 7, input: "cargo build" } } },
  ])("still go out with $flaw", async ({ fields }) => {
    await database.db.updateSettings({ rtkEnabled: true });
    await send({ client: customToolClient(() => fields), model, calls: [PASSED] });

    expect(sentBodies).toHaveLength(1);
    expectShrunk(textEndingIn("passed", sentBodies[0]));
  });
});

it.each([
  { declaration: "custom", client: customToolClient(nestedCustomCall) },
  {
    declaration: "a function",
    client: { ...customToolClient(nestedCustomCall), tool: chatClient.tool },
  },
])(
  "OpenAI Codex gets a file read by an earlier custom call whole, the tool declared as $declaration",
  async ({ client }) => {
    await database.db.updateSettings({ rtkEnabled: true });
    await send({ client, model: "cx/gpt-5.4", calls: [readWith("Read")], tools: ["Read"] });

    expect(sentBodies).toHaveLength(1);
    expect(textEndingIn("read", sentBodies[0])).toContain(buildLog("read"));
  },
);

const PROVIDERS_WITHOUT_A_FAILURE_FIELD = PROVIDERS.filter(({ name }) =>
  ["OpenAI Codex", "Gemini", "Vertex", "Groq", "Ollama Cloud"].includes(name),
);

it.each(PROVIDERS_WITHOUT_A_FAILURE_FIELD)(
  "$name gets no extra field for a failed command",
  async ({ model }) => {
    await database.db.updateSettings({ rtkEnabled: false });
    for (const failed of [true, false]) {
      await send({ client: claudeClientSendingText, model, calls: [{ ...FAILED, failed }] });
    }
    const [forFailed, forPassed] = sentBodies.map((body) => JSON.parse(body));
    expect(forFailed).toEqual(forPassed);
  },
);

it.each(PROVIDERS)(
  "$name gets a file read whole when a later command reuses its call id",
  async ({ model }) => {
    await database.db.updateSettings({ rtkEnabled: true });
    const calls = [readWith("Read"), { ...PASSED, id: "call_read" }];
    await send({ client: claudeClientSendingText, model, calls });

    expect(sentBodies).toHaveLength(1);
    expect(textEndingIn("read", sentBodies[0])).toContain(buildLog("read"));
    expectShrunk(textEndingIn("passed", sentBodies[0]));
  },
);

const TOOL_USE = { type: "tool_use", ...BASH_CALL };
const TOOL_RESULT = {
  type: "tool_result",
  tool_use_id: BASH_CALL.id,
  is_error: true,
  content: FAILED.output,
};
const DROP_UNPAIRED_RESULTS = ["Gemini", "Gemini CLI", "Antigravity", "Vertex", "Google AI plan"];
const REFUSE_NULL_ENTRIES = ["Kiro"];

async function sendMalformed({ model, call = TOOL_USE, results }) {
  await database.db.updateSettings({ rtkEnabled: true });
  const turns = () => [
    { role: "assistant", content: [call] },
    { role: "user", content: results },
  ];
  await send({ client: { ...claudeClientSendingText, turns }, model, calls: [BASH_CALL] });
  expect(sentBodies).toHaveLength(1);
  return textEndingIn("failed", sentBodies[0]);
}

describe.each([
  { flaw: "a call without an id", call: { ...TOOL_USE, id: undefined }, results: [TOOL_RESULT] },
  { flaw: "a result without an id", results: [{ ...TOOL_RESULT, tool_use_id: undefined }] },
  { flaw: "a result with an unknown id", results: [{ ...TOOL_RESULT, tool_use_id: "unknown" }] },
])("a conversation with $flaw", ({ call, results }) => {
  it.each(PROVIDERS)("still goes out to $name", async ({ model, name }) => {
    const sent = await sendMalformed({ model, call, results });
    if (DROP_UNPAIRED_RESULTS.includes(name)) expect(sent).toBeUndefined();
    else expect(sent).toContain(FAILED.output);
  });
});

it.each(PROVIDERS)("a tool result without content still goes out to $name", async ({ model }) => {
  const withoutContent = { ...TOOL_RESULT, tool_use_id: "unknown", content: null };
  const sent = await sendMalformed({ model, results: [TOOL_RESULT, withoutContent] });
  expect(sent).toContain(FAILED.output);
});

it.each(PROVIDERS.filter(({ name }) => !REFUSE_NULL_ENTRIES.includes(name)))(
  "a tool result with a null entry still goes out to $name",
  async ({ model }) => {
    const content = [null, { type: "text", text: FAILED.output }];
    const sent = await sendMalformed({ model, results: [{ ...TOOL_RESULT, content }] });
    expect(sent).toContain(FAILED.output);
  },
);

it("the next model of a combo gets the failed command whole too", async () => {
  const models = ["groq/llama-3.3-70b-versatile", "gemini/gemini-2.5-flash", "ollama/gpt-oss:120b"];
  await database.db.updateSettings({ rtkEnabled: true });
  await database.db.createCombo({ name: "failing-builds", models });
  await send({ client: claudeClientSendingText, model: "failing-builds", calls: [FAILED, PASSED] });

  expect(sentBodies).toHaveLength(models.length);
  for (const body of sentBodies) {
    expect(textEndingIn("failed", body)).toContain(buildLog("failed"));
    expectShrunk(textEndingIn("passed", body));
  }
});
