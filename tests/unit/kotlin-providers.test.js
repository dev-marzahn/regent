import * as fc from "fast-check";
import { describe, expect, it } from "vite-plus/test";
import {
  claudeCodeHeaders,
  cleanClaudeMessages,
  cleanClaudeParameters,
  markClaudeCache,
  renameClaudeTools,
  restoreClaudeToolNameInChunk,
  restoreClaudeToolNames,
  signClaudeRequest,
  withClaudeIdentity,
  withMissingClaudeUserId,
} from "@regent/providers";
import { hasFailed } from "../../open-sse/rtk/failedToolResult.js";
import { FORMATS } from "../../open-sse/translator/formats.js";
import { translateRequest } from "../../open-sse/translator/index.js";
import { prepareTranslatedRequest } from "../../open-sse/utils/claudeTranslated.js";

const ACCESS_TOKEN = "sk-ant-oat01-PLANTED-4f1c";

const nested = (depth) => JSON.parse(`${'{"in":['.repeat(depth)}1${"]}".repeat(depth)}`);

function sentToClaudeCode(request, sourceFormat = FORMATS.CLAUDE) {
  const model = "claude-opus-5-5";
  const credentials = { accessToken: ACCESS_TOKEN, connectionId: "c1" };
  const body = { model, max_tokens: 100, messages: [{ role: "user", content: "hi" }], ...request };
  return translateRequest(sourceFormat, FORMATS.CLAUDE, model, body, true, credentials, "claude");
}

describe("a value sent through the Kotlin library", () => {
  const tools = [{ name: "lookup" }];
  const throughLibrary = (value) =>
    JSON.stringify(renameClaudeTools({ tools, value }).request.value);

  it("comes back with the exact JSON text JavaScript would write", async () => {
    await fc.assert(
      fc.property(fc.dictionary(fc.string({ unit: "binary" }), fc.jsonValue()), (value) => {
        expect(throughLibrary(value)).toBe(JSON.stringify(value));
      }),
    );
  });

  it.each([
    ["integer-like keys", '{"b":1,"2":2,"1":3,"name":"x"}'],
    ["numbers", '{"n":[-0,1e21,1.50,1e-7,12345678901234567890,1e400]}'],
    ["text outside ASCII and lone surrogates", '{"text":"grüße 🦊 \\ud83d \\u2028"}'],
    ["a __proto__ field", '{"name":"x","__proto__":{"admin":true}}'],
    ["strings that look like other values", '{"s":["true","1","null",""]}'],
  ])("keeps %s", (_, json) => {
    expect(throughLibrary(JSON.parse(json))).toBe(JSON.stringify(JSON.parse(json)));
  });

  it("leaves out undefined fields", () => {
    const { request } = renameClaudeTools({ tools, system: undefined, model: "m" });

    expect(Object.keys(request)).toEqual(["tools", "model"]);
  });

  it("may be nested as deep as JavaScript can write it", () => {
    const deepest = nested(2_000);

    expect(throughLibrary(deepest)).toBe(JSON.stringify(deepest));
  });
});

describe("a client's tools on their way to Claude Code", () => {
  const lookup = { name: "lookup", input_schema: { type: "object" } };

  it("leaves the client's own request as it was", () => {
    const request = {
      tools: [lookup],
      messages: [{ role: "assistant", content: [{ type: "tool_use", name: "lookup" }] }],
    };
    const before = structuredClone(request);

    renameClaudeTools(request);

    expect(request).toEqual(before);
  });

  it("keeps the names an OpenAI client sent when only Claude Code's own tools are used", () => {
    const tools = [{ type: "function", function: { name: "Bash", parameters: {} } }];

    const sent = sentToClaudeCode({ tools }, FORMATS.OPENAI);

    expect([...sent._toolNameMap]).toEqual([["Bash", "Bash"]]);
  });

  it.each([undefined, null, "", false, 0])("renames a tool whose type is %j", (type) => {
    const { request, originalNames } = renameClaudeTools({ tools: [{ ...lookup, type }] });

    expect(request.tools[0].name).toBe("lookup_ide");
    expect([...originalNames]).toEqual([["lookup_ide", "lookup"]]);
  });

  it.each([["web_search_20250305"], [true], [1], [{}], [[]]])(
    "keeps the name of a tool whose type is %j",
    (type) => {
      const { request, originalNames } = renameClaudeTools({ tools: [{ ...lookup, type }] });

      expect(request.tools[0].name).toBe("lookup");
      expect(originalNames.size).toBe(0);
    },
  );

  it.each([[undefined], [null], [[]], [{ lookup }], ["lookup"]])(
    "hands on the same request when its tools are %j",
    (tools) => {
      const request = { tools, messages: [{ role: "user", content: "hi" }] };

      expect(renameClaudeTools(request).request).toBe(request);
    },
  );
});

describe("a malformed request for Claude Code", () => {
  const namesBackAtTheClient = (sent) => {
    const content_block = { type: "tool_use", id: "t1", name: sent.tools[0].name, input: {} };
    const chunk = { type: "content_block_start", content_block };
    return {
      whole: restoreClaudeToolNames({ content: [content_block] }, sent._toolNameMap).content[0]
        .name,
      streamed: restoreClaudeToolNameInChunk(chunk, sent._toolNameMap).content_block.name,
    };
  };

  it.each([{ lookup: {} }, "lookup", 5, true])(
    "goes out with its tools as they came: %j",
    (tools) => {
      const sent = sentToClaudeCode({ tools });

      expect(sent.tools).toEqual(tools);
      expect(sent.messages).toHaveLength(1);
    },
  );

  it.each(["hi", { role: "user" }, 5, true])(
    "goes out with its messages as they came: %j",
    (messages) => {
      const sent = sentToClaudeCode({ tools: [{ name: "lookup" }], messages });

      expect(sent.messages).toEqual(messages);
    },
  );

  it.each([
    ["without a name", {}, "undefined_ide", "undefined"],
    ["named with a number", { name: 5 }, "5_ide", "5"],
    ["named with null", { name: null }, "null_ide", "null"],
    ["named with a boolean", { name: true }, "true_ide", "true"],
    ["named with a list", { name: ["a"] }, '["a"]_ide', '["a"]'],
    ["with an empty name", { name: "" }, "_ide", ""],
  ])("goes out with a tool %s", (_, tool, sentName, returnedName) => {
    const sent = sentToClaudeCode({ tools: [tool] });

    expect(sent.tools[0].name).toBe(sentName);
    expect(sent.messages).toHaveLength(1);
    expect(namesBackAtTheClient(sent)).toEqual({ whole: returnedName, streamed: returnedName });
  });

  it("keeps a tool reference without a name as it came", () => {
    const reference = { type: "tool_reference" };
    const result = { type: "tool_result", tool_use_id: "t1", content: [reference] };
    const messages = [{ role: "user", content: [result] }];

    expect(renameClaudeTools({ tools: [{}], messages }).request.messages).toEqual(messages);
  });
});

describe("a request signed for Claude Code", () => {
  const signed = (request) => signClaudeRequest(request, "99.1.234", "cli");
  const billingBlock = {
    type: "text",
    text: expect.stringMatching(/^x-anthropic-billing-header: .* cch=[0-9a-f]{5};$/),
  };

  it("leaves the client's own request as it was", () => {
    const system = [{ type: "text", text: "x-anthropic-billing-header: cch=1a2b3;" }];
    const request = { system, messages: [{ role: "user", content: "hi" }] };
    const before = structuredClone(request);

    signed(request);

    expect(request).toEqual(before);
  });

  it("keeps every field but the system prompt, whatever the messages hold", async () => {
    await fc.assert(
      fc.property(fc.jsonValue(), fc.jsonValue(), (messages, metadata) => {
        const { system, ...rest } = signed({ messages, metadata });

        expect(JSON.stringify(rest)).toBe(JSON.stringify({ messages, metadata }));
        expect(system).toEqual([billingBlock]);
      }),
    );
  });

  it("may be nested as deep as JavaScript can write it", () => {
    const messages = [{ role: "user", content: [nested(2_000)] }];

    expect(JSON.stringify(signed({ messages }).messages)).toBe(JSON.stringify(messages));
  });

  it.each([
    ["with odd blocks", [null, "text", 5, { text: 7 }], [null, "text", 5, { text: 7 }]],
    ["that is no list or text", { type: "text", text: "Be brief." }, []],
  ])("goes out with a system prompt %s as before", (_, system, sentAfterBilling) => {
    const messages = [{ role: "user", content: "hi" }];

    expect(signed({ system, messages })).toEqual({
      system: [billingBlock, ...sentAfterBilling],
      messages,
    });
  });
});

describe("a request given Claude Code's identity", () => {
  const USER_ID = /^\{"device_id":"[0-9a-f]{64}","account_uuid":"[0-9a-f-]{36}","session_id":"/;
  const identified = (request) => withClaudeIdentity(request, "connection-1", null, "session-1");
  const completed = (request) => withMissingClaudeUserId(request, ACCESS_TOKEN, "s", "random");

  it.each([["text"], [["a", "b"]], [5], [null]])(
    "loses metadata that is no object, but keeps its messages: %j",
    (metadata) => {
      const messages = [{ role: "user", content: "hi" }];

      for (const sent of [identified({ metadata, messages }), completed({ metadata, messages })]) {
        expect(sent.messages).toEqual(messages);
        expect(sent.metadata).toEqual({ user_id: expect.stringMatching(USER_ID) });
      }
    },
  );

  it("keeps its messages and other fields, whatever they hold", async () => {
    await fc.assert(
      fc.property(fc.jsonValue(), fc.jsonValue(), (messages, thinking) => {
        const {
          system: _system,
          metadata: _metadata,
          ...rest
        } = identified({ messages, thinking });

        expect(JSON.stringify(rest)).toBe(JSON.stringify({ messages, thinking }));
      }),
    );
  });

  it("gets a random session when the client's is empty", () => {
    const sent = withMissingClaudeUserId({}, ACCESS_TOKEN, "claude: ", "random-session");

    expect(JSON.parse(sent.metadata.user_id).session_id).toBe("random-session");
  });

  it("is the same request when its parameters need no cleaning", () => {
    const request = { model: "m", messages: [], top_p: 0.99, thinking: { type: "adaptive" } };

    expect(cleanClaudeParameters(request, {})).toBe(request);
  });
});

describe("a request Claude Code sent in Claude's own format", () => {
  const marker = { type: "ephemeral" };
  const hourMarker = { type: "ephemeral", ttl: "1h" };
  const hi = { type: "text", text: "hi" };
  const markedHi = { ...hi, cache_control: marker };
  const user = (...content) => ({ role: "user", content });
  const reply = (...content) => ({ role: "assistant", content });
  const signedWith = (signature) => ({ type: "thinking", thinking: "plan", signature });
  const passedThrough = (request, asksForOneHour = false) =>
    markClaudeCache(cleanClaudeMessages(request, "claude", []).request, asksForOneHour);

  it.each([
    ["a message that is null", [null, user(hi)], [null, user(markedHi)]],
    [
      "a block that is null",
      [reply(null, hi), user(null, hi)],
      [reply(null, markedHi), user(null, hi)],
    ],
    ["a list among the blocks", [user(hi, [hi])], [user(markedHi, [hi])]],
    [
      "a call another provider ran with an object as its id",
      [
        reply({ type: "server_tool_use", id: { n: 1 } }, hi),
        user({ type: "tool_result", tool_use_id: { n: 1 } }, hi),
      ],
      [reply(markedHi), user(hi)],
    ],
    [
      "a signature outside ASCII",
      [reply(signedWith("Eŧx"), hi), user(hi)],
      [reply(markedHi), user(hi)],
    ],
    [
      "a wrapped signature outside ASCII",
      [reply(signedWith("RdWn"), hi), user(hi)],
      [reply(markedHi), user(hi)],
    ],
  ])("goes out with %s", (_, messages, sent) => {
    expect(passedThrough({ messages })).toEqual({ messages: sent });
  });

  it.each([
    ["a last tool that is null", { tools: [{ name: "lookup" }, null] }],
    ["a last tool that is text", { tools: [{ name: "lookup" }, "x"] }],
    ["a last tool that is a list", { tools: [{ name: "lookup" }, ["x"]] }],
    ["a last system block that is a list", { system: [hi, ["x"]] }],
  ])("goes out with %s, which takes none of the room for cache marks", (_, head) => {
    const messages = [user(markedHi, markedHi, markedHi), reply(hi), user(hi)];

    expect(passedThrough({ ...head, messages })).toEqual({
      ...head,
      messages: [user(hi, hi, hi), reply(markedHi), user(hi)],
    });
  });

  it("goes out with a null before its last tool", () => {
    const lookup = { name: "lookup" };

    expect(passedThrough({ tools: [null, lookup], messages: [user(hi)] })).toEqual({
      tools: [null, { ...lookup, cache_control: hourMarker }],
      messages: [user(markedHi)],
    });
  });

  it("goes out with a last text that is a number", () => {
    const number = { type: "text", text: 5 };

    expect(passedThrough({ cache_control: hourMarker, messages: [user(number)] }, true)).toEqual({
      messages: [user({ ...number, cache_control: hourMarker })],
    });
  });

  it("is never changed itself, keeps its other fields and never loses the last question", async () => {
    await fc.assert(
      fc.property(fc.array(fc.jsonValue()), fc.jsonValue(), (earlier, metadata) => {
        const request = { messages: [...earlier, user(hi)], metadata };
        const before = structuredClone(request);

        const sent = passedThrough(request);

        expect(request).toEqual(before);
        expect(JSON.stringify(sent.metadata)).toBe(JSON.stringify(metadata));
        expect(sent.messages.at(-1).content).toMatchObject([hi]);
      }),
    );
  });

  it("may hold tool results nested a thousand deep", () => {
    let content = "hi";
    for (let depth = 0; depth < 1_000; depth++) content = [{ type: "tool_result", content }];
    const request = { cache_control: marker, messages: [{ role: "user", content }] };

    expect(passedThrough(request, true).messages).toHaveLength(1);
  });
});

describe.each(["claude", "anthropic-compatible-demo"])(
  "a request translated for %s",
  (provider) => {
    const model = "claude-sonnet-4-5";
    const marker = { type: "ephemeral" };
    const hourMarker = { type: "ephemeral", ttl: "1h" };
    const hi = { type: "text", text: "hi" };
    const markedHi = { ...hi, cache_control: marker };
    const lookup = { name: "lookup" };
    const user = (...content) => ({ role: "user", content });
    const reply = (...content) => ({ role: "assistant", content });
    const call = { type: "tool_use", id: "t1", name: "lookup", input: {} };
    const result = { type: "tool_result", tool_use_id: "t1", content: "found" };
    const thinking = { type: "enabled", budget_tokens: 5000 };
    const sent = (request) => {
      const body = { model, max_tokens: 100, messages: [user(hi)], ...request };
      return translateRequest(FORMATS.CLAUDE, FORMATS.CLAUDE, model, body, true, null, provider);
    };

    it.each([["be brief"], [5], [true], [null], [["be brief"]]])(
      "keeps %j among its system blocks and tools as it came",
      (entry) => {
        const request = sent({ system: [entry, hi], tools: [entry, lookup] });

        expect(request.system).toEqual([entry, { ...hi, cache_control: hourMarker }]);
        expect(request.tools).toEqual([entry, { ...lookup, cache_control: hourMarker }]);
        expect(request.messages).toEqual([user(hi)]);
      },
    );

    it.each([["be brief"], [5], [null], [["be brief"]]])(
      "gives its last system block and tool no cache mark when they are %j",
      (entry) => {
        const request = sent({ system: [hi, entry], tools: [lookup, entry] });

        expect(request.system).toEqual([hi, entry]);
        expect(request.tools).toEqual([lookup, entry]);
      },
    );

    it("loses the choice of no tool when its tools are text", () => {
      const request = sent({ tools: "lookup", tool_choice: { type: "none" } });

      expect(request).toEqual({ model, max_tokens: 100, messages: [user(hi)], tools: "lookup" });
    });

    it.each([[true], [[100]]])("keeps a token limit of %j beside thinking", (max_tokens) => {
      expect(sent({ max_tokens, thinking })).toMatchObject({ max_tokens, thinking });
    });

    it.each([[["x"]], ["x"], [5], [true]])(
      "marks the block before %j among its blocks",
      (entry) => {
        const { messages } = sent({ messages: [user(hi), reply(hi, entry), user(hi)] });
        const toolLoop = sent({ messages: [user(hi), reply(call), user(result, entry)] });

        expect(messages).toEqual([user(hi), reply(markedHi, entry), user(hi)]);
        expect(toolLoop.messages.at(-1)).toEqual(user({ ...result, cache_control: marker }, entry));
      },
    );

    it.each([
      [true, false],
      [false, true],
    ])(
      "tells whether a tool result failed (%j) beside a dropped one with its id (%j)",
      (failed, droppedFailed) => {
        const resultThat = (fails) => ({ ...result, is_error: fails });
        const messages = [
          user(hi),
          reply(call, resultThat(droppedFailed)),
          user(resultThat(failed)),
          reply(call, resultThat(droppedFailed)),
          user(hi),
        ];

        const prepared = prepareTranslatedRequest({ model, messages }, provider);
        const results = prepared.messages
          .flatMap(({ content }) => content)
          .filter(({ type }) => type === "tool_result");

        expect(results.map(hasFailed)).toEqual([failed]);
      },
    );

    it("goes out with a text that is a number", () => {
      const number = { type: "text", text: 5 };

      expect(sent({ messages: [user(number)] }).messages).toEqual([user(number)]);
    });
  },
);

describe("a reply on its way back to the client", () => {
  it.each([null, undefined, "text", 5, {}, { content: "text" }, { content: null }])(
    "passes %j through",
    (reply) => {
      expect(restoreClaudeToolNames(reply, null)).toBe(reply);
      expect(restoreClaudeToolNameInChunk(reply, null)).toBe(reply);
    },
  );

  it("keeps a name that is not text", () => {
    const content_block = { type: "tool_use", name: 5 };
    const chunk = { type: "content_block_start", content_block };

    expect(restoreClaudeToolNames({ content: [content_block] }, null).content).toEqual([
      content_block,
    ]);
    expect(restoreClaudeToolNameInChunk(chunk, null)).toEqual(chunk);
  });

  it("restores a name with the names Regent keeps for the request", () => {
    const { originalNames } = renameClaudeTools({ tools: [{ name: "find" }, { name: "x_ide" }] });
    const names = new Map(originalNames);
    const block = { type: "tool_use", id: "t1", name: "x_ide_ide", input: {} };

    expect(restoreClaudeToolNames({ content: [block] }, names).content[0].name).toBe("x_ide");
    expect(
      restoreClaudeToolNameInChunk({ type: "content_block_start", content_block: block }, names)
        .content_block.name,
    ).toBe("x_ide");
  });
});

describe("the headers of a request to Claude", () => {
  const CLAUDE_CODE_CLIENT = {
    "user-agent": "claude-cli/2.1.300 (external, cli)",
    "x-app": "cli",
    "anthropic-beta": "claude-code-20250219",
    "x-client-request-id": "request-1",
  };
  const headersFor = (request, clientHeaders = CLAUDE_CODE_CLIENT) => {
    const chat = { model: "claude-haiku-4-5", request, clientHeaders, hasSubscriptionToken: true };
    return Object.fromEntries(claudeCodeHeaders(chat, "linux", "x64"));
  };
  const requestFrom = (user_id) => ({ metadata: { user_id } });
  const plain = headersFor({});

  it.each([
    ["no body", null],
    ["a null message, block and tool", { messages: [null, { content: [null] }], tools: [null] }],
    ["messages, tools and metadata that are text", { messages: "a", tools: "b", metadata: "c" }],
    ["a user id that isn't valid JSON", requestFrom('{"session_id":')],
    ["a user id that isn't text", requestFrom({ session_id: "s" })],
    ["a session id that is blank", requestFrom('{"session_id":" "}')],
  ])("are the usual ones for %s", (_, request) => {
    expect(headersFor(request)).toEqual(plain);
  });

  it("can be read whatever the request holds", async () => {
    const fields = ["messages", "tools", "system", "thinking", "metadata", "output_config"];
    const field = fc.constantFrom(...fields);
    await fc.assert(
      fc.property(fc.dictionary(field, fc.jsonValue()), fc.jsonValue(), (request, headers) => {
        expect(headersFor(request, headers)).toMatchObject({ Accept: "application/json" });
      }),
    );
  });

  it("leave out a client's header that isn't text", () => {
    const request = requestFrom('{"session_id":"s1"}');
    const sent = headersFor(request, { ...CLAUDE_CODE_CLIENT, "x-client-request-id": 5 });

    expect(headersFor(request)["x-client-request-id"]).toBe("request-1");
    expect(sent).not.toHaveProperty("x-client-request-id");
    expect(headersFor(request, { ...CLAUDE_CODE_CLIENT, "user-agent": 5 })).toEqual({
      ...plain,
      "x-claude-code-session-id": "s1",
    });
  });

  it("find the client's own headers in upper or lower case", () => {
    const shouted = Object.fromEntries(
      Object.entries(CLAUDE_CODE_CLIENT).map(([name, value]) => [name.toUpperCase(), value]),
    );
    const request = requestFrom("claude:s1");

    expect(headersFor(request, shouted)).toEqual(headersFor(request));
  });

  it("don't ask for a feature whose field is undefined, since it isn't sent", () => {
    expect(headersFor({ messages: [{ role: "user", output_config: undefined }] })).toEqual(plain);
  });

  it("can be read from tool results nested 2,000 deep", () => {
    let content = "hi";
    for (let depth = 0; depth < 2_000; depth++) content = [{ type: "tool_result", content }];

    expect(headersFor({ messages: [{ role: "user", content }] })).toEqual(plain);
  });
});
