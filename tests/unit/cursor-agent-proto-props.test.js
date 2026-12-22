import * as fc from "fast-check";
import { describe, expect, it } from "vite-plus/test";
import {
  decodeAgentValue,
  decodeMcpArgs,
  decodeMessage,
  encodeAgentValue,
  encodeField,
  encodeMcpResultError,
  encodeMcpResultSuccess,
  encodeMcpResultToolNotFound,
  encodeMcpToolDefinition,
  encodeMcpTools,
} from "../../open-sse/utils/cursorProtobuf.js";
import { buildAgentRunFrame, isAgentCapableRequest } from "../../open-sse/executors/cursor.js";

const LEN = 2;

function mapEntry(k, v) {
  return Buffer.concat([
    Buffer.from(
      encodeField(
        2,
        LEN,
        Buffer.concat([
          Buffer.from(encodeField(1, LEN, k)),
          Buffer.from(encodeField(2, LEN, encodeAgentValue(v))),
        ]),
      ),
    ),
  ]);
}

const jsonValueArb = fc.letrec((tie) => ({
  value: fc.oneof(
    { depthSize: "small" },
    fc.constant(null),
    fc.boolean(),
    fc.string({ maxLength: 24 }),
    fc.integer({ min: -100000, max: 100000 }),
    fc.double({ noNaN: true, noDefaultInfinity: true }).map((n) => (Object.is(n, -0) ? 0 : n)),
    fc.array(tie("value"), { maxLength: 4 }),
    fc.dictionary(fc.string({ minLength: 1, maxLength: 12 }), tie("value"), { maxKeys: 4 }),
  ),
})).value;

describe("Cursor AgentService protobuf codec", () => {
  it("round-trips arbitrary JSON values through google.protobuf.Value", async () => {
    await fc.assert(
      fc.property(jsonValueArb, (value) => {
        expect(decodeAgentValue(encodeAgentValue(value))).toEqual(value);
      }),
    );
  });

  it("keeps a __proto__ key nested in a decoded value as an own property", () => {
    const json = '{"outer":{"__proto__":{"polluted":true},"kept":1}}';
    const { outer } = decodeAgentValue(encodeAgentValue(JSON.parse(json)));

    expect(JSON.stringify({ outer })).toBe(json);
    expect(Object.getPrototypeOf(outer)).toBe(Object.prototype);
  });

  it("keeps a __proto__ tool argument as an own property", () => {
    const { args } = decodeMcpArgs(
      Buffer.concat([mapEntry("__proto__", { polluted: true }), mapEntry("kept", 1)]),
    );

    expect(JSON.stringify(args)).toBe('{"__proto__":{"polluted":true},"kept":1}');
    expect(Object.getPrototypeOf(args)).toBe(Object.prototype);
  });

  it("maps reasoning effort parameters onto RequestedModel and omits empty/none efforts", async () => {
    await fc.assert(
      fc.property(
        fc.constantFrom(
          ["gpt-5.2", "high", "reasoning", "high"],
          ["claude-4.6-opus", "minimal", "effort", "low"],
          ["composer-2.5", "ultra", "effort", "max"],
        ),
        ([model, effort, key, value]) => {
          const frame = buildAgentRunFrame([{ role: "user", content: "hi" }], model, [], effort);
          const run = decodeMessage(decodeMessage(frame.subarray(5)).get(1)[0].value);
          const requested = decodeMessage(run.get(9)[0].value);
          const parameter = decodeMessage(requested.get(3)[0].value);
          expect(Buffer.from(parameter.get(1)[0].value).toString()).toBe(key);
          expect(Buffer.from(parameter.get(2)[0].value).toString()).toBe(value);
          expect(Buffer.from(requested.get(1)[0].value).toString()).toBe(model);
          expect(run.has(3)).toBe(true);
        },
      ),
    );

    await fc.assert(
      fc.property(fc.constantFrom(null, "none", ""), (effort) => {
        const frame = buildAgentRunFrame([{ role: "user", content: "hi" }], "gpt-5.2", [], effort);
        const run = decodeMessage(decodeMessage(frame.subarray(5)).get(1)[0].value);
        expect(decodeMessage(run.get(9)[0].value).has(3)).toBe(false);
      }),
    );
  });

  it("encodes MCP tool definitions in both nested and flat shapes and wraps lists", () => {
    const schema = {
      type: "object",
      properties: {
        query: { type: "string", description: "search query" },
        opts: { type: "array", items: { type: "string" } },
      },
      required: ["query"],
    };
    const nested = decodeMessage(
      encodeMcpToolDefinition({
        function: { name: "get_weather", description: "Get weather", parameters: schema },
      }),
    );
    expect(Buffer.from(nested.get(1)[0].value).toString("utf8")).toBe("get_weather");
    expect(Buffer.from(nested.get(2)[0].value).toString("utf8")).toBe("Get weather");
    expect(Buffer.from(nested.get(4)[0].value).toString("utf8")).toBe("regent");
    expect(Buffer.from(nested.get(5)[0].value).toString("utf8")).toBe("get_weather");
    expect(decodeAgentValue(nested.get(3)[0].value)).toEqual(schema);

    const flat = decodeMessage(
      encodeMcpToolDefinition({ name: "noop", description: "d", inputSchema: { type: "object" } }),
    );
    expect(Buffer.from(flat.get(1)[0].value).toString("utf8")).toBe("noop");

    expect(encodeMcpTools([]).length).toBe(0);
    expect(encodeMcpTools().length).toBe(0);
    const wrapped = decodeMessage(
      encodeMcpTools([
        { function: { name: "get_weather", parameters: { type: "object" } } },
        { function: { name: "calculate", parameters: { type: "object" } } },
      ]),
    );
    expect(wrapped.get(1).length).toBe(2);
  });

  it("decodes McpArgs with typed arguments and empty maps", () => {
    const mcpArgs = Buffer.concat([
      Buffer.from(encodeField(1, LEN, "get_weather")),
      mapEntry("city", "Hanoi"),
      mapEntry("count", 5),
      mapEntry("flag", true),
      mapEntry("nested", { a: [1, 2] }),
      Buffer.from(encodeField(3, LEN, "call_abc")),
      Buffer.from(encodeField(5, LEN, "get_weather")),
    ]);
    expect(decodeMcpArgs(mcpArgs)).toMatchObject({
      name: "get_weather",
      toolName: "get_weather",
      toolCallId: "call_abc",
      args: { city: "Hanoi", count: 5, flag: true, nested: { a: [1, 2] } },
    });

    const emptyArgs = Buffer.concat([
      Buffer.from(encodeField(1, LEN, "noop")),
      Buffer.from(encodeField(5, LEN, "noop")),
    ]);
    expect(decodeMcpArgs(emptyArgs).args).toEqual({});
  });

  it("encodes McpResult text, image, mixed, error, and toolNotFound payloads", () => {
    const ok = decodeMessage(
      decodeMessage(
        encodeMcpResultSuccess({ textItems: ['{"temp":32}', "line2"], isError: false }),
      ).get(1)[0].value,
    );
    expect(ok.get(1).length).toBe(2);
    expect(ok.get(2)[0].value).toBe(0);

    const errFlag = decodeMessage(
      decodeMessage(encodeMcpResultSuccess({ textItems: ["fail"], isError: true })).get(1)[0].value,
    );
    expect(errFlag.get(2)[0].value).toBe(1);

    const imgBytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47]);
    const mixed = decodeMessage(
      decodeMessage(
        encodeMcpResultSuccess({
          textItems: ["see image"],
          imageItems: [{ data: imgBytes, mimeType: "image/png" }],
        }),
      ).get(1)[0].value,
    );
    expect(mixed.get(1).length).toBe(2);
    const imgItem = decodeMessage(decodeMessage(mixed.get(1)[1].value).get(2)[0].value);
    expect(Buffer.from(imgItem.get(1)[0].value)).toEqual(Buffer.from(imgBytes));
    expect(Buffer.from(imgItem.get(2)[0].value).toString("utf8")).toBe("image/png");

    const errMsg = decodeMessage(encodeMcpResultError("tool crashed"));
    expect(
      Buffer.from(decodeMessage(errMsg.get(2)[0].value).get(1)[0].value).toString("utf8"),
    ).toBe("tool crashed");

    const notFound = decodeMessage(encodeMcpResultToolNotFound("missing_tool"));
    expect(
      Buffer.from(decodeMessage(notFound.get(5)[0].value).get(1)[0].value).toString("utf8"),
    ).toBe("missing_tool");
  });
});

describe("Cursor AgentService request classification and frame building", () => {
  it("accepts text and tool histories and rejects image or missing messages", () => {
    expect(isAgentCapableRequest({ messages: [{ role: "user", content: "hi" }] })).toBe(true);
    expect(
      isAgentCapableRequest({
        messages: [{ role: "user", content: [{ type: "text", text: "hi" }] }],
        tools: [{ function: { name: "t" } }],
      }),
    ).toBe(true);
    expect(
      isAgentCapableRequest({
        messages: [
          { role: "user", content: "weather?" },
          {
            role: "assistant",
            content: null,
            tool_calls: [
              { id: "c1", type: "function", function: { name: "get_weather", arguments: "{}" } },
            ],
          },
          { role: "tool", tool_call_id: "c1", content: "sunny" },
          { role: "user", content: "thanks" },
        ],
      }),
    ).toBe(true);
    expect(
      isAgentCapableRequest({ messages: [{ role: "user", content: [{ type: "image_url" }] }] }),
    ).toBe(false);
    expect(isAgentCapableRequest({})).toBe(false);
    expect(isAgentCapableRequest(null)).toBe(false);
  });

  it("encodes system prompt, tools, and conversation history into AgentRun frames", () => {
    const textFrame = buildAgentRunFrame(
      [
        { role: "system", content: "be brief" },
        { role: "user", content: "hi" },
      ],
      "gpt-5.2",
      [],
    ).subarray(5);
    const run = decodeMessage(decodeMessage(textFrame).get(1)[0].value);
    expect(run.has(8)).toBe(false);
    expect(run.has(4)).toBe(false);
    expect(run.has(3)).toBe(true);
    const userAction = decodeMessage(decodeMessage(run.get(2)[0].value).get(1)[0].value);
    const userText = Buffer.from(
      decodeMessage(userAction.get(1)[0].value).get(1)[0].value,
    ).toString("utf8");
    expect(userText).toContain("be brief");
    expect(userText).toContain("hi");

    const toolsFrame = buildAgentRunFrame(
      [
        { role: "user", content: "weather in Tokyo?" },
        {
          role: "assistant",
          content: null,
          tool_calls: [
            {
              id: "c1",
              type: "function",
              function: { name: "get_weather", arguments: '{"city":"Tokyo"}' },
            },
          ],
        },
        { role: "tool", tool_call_id: "c1", content: "18C cloudy" },
        { role: "user", content: "thanks" },
      ],
      "gpt-5.2",
      [
        {
          function: {
            name: "get_weather",
            description: "weather",
            parameters: { type: "object", properties: { city: { type: "string" } } },
          },
        },
      ],
    ).subarray(5);
    const toolsRun = decodeMessage(decodeMessage(toolsFrame).get(1)[0].value);
    expect(decodeMessage(toolsRun.get(4)[0].value).get(1).length).toBe(1);
    const histAction = decodeMessage(decodeMessage(toolsRun.get(2)[0].value).get(1)[0].value);
    expect(decodeMessage(histAction.get(7)[0].value).get(1).length).toBeGreaterThanOrEqual(2);
  });
});
