import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import { withOneResponsesFailure } from "../../open-sse/handlers/chatCore/oneResponsesFailure.js";

const ERROR_EVENT = 'event: error\ndata: {"type":"error","message":"busy"}\n\n';
const ANSWER = [
  'event: response.created\r\ndata: {"type":"response.created","response":{"error":null}}\r\n\r\n',
  'data: {"type":"response.output_text.delta","delta":"Grüße"}\n',
  "data: not json\n: comment\n\n",
  'event: response.completed\ndata: {"type":"response.completed","response":{"status":"completed"}}',
].join("");

function provider() {
  const cancel = vi.fn();
  let source;
  const stream = new ReadableStream({ start: (controller) => (source = controller), cancel });
  return { source, stream: withOneResponsesFailure(stream), cancel };
}
const send = (source, text) => source.enqueue(new TextEncoder().encode(text));

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

describe("a Responses stream", () => {
  it("without a failure keeps its bytes, however they are cut up", async () => {
    const { source, stream } = provider();
    for (const byte of new TextEncoder().encode(ANSWER)) source.enqueue(Uint8Array.of(byte));
    source.close();

    expect(await new Response(stream).text()).toBe(ANSWER);
  });

  it("that fails with a message in one event and a code in the next ends with both", async () => {
    const { source, stream } = provider();
    const failed = { type: "response.failed", response: { id: "resp_1", status: "failed" } };
    const withCode = { ...failed, response: { ...failed.response, error: { code: "slow_down" } } };
    send(source, `${ERROR_EVENT}event: response.failed\ndata: ${JSON.stringify(withCode)}\n\n`);
    source.close();

    const text = await new Response(stream).text();

    expect(text.match(/^event: .+$/gm)).toEqual(["event: response.failed"]);
    expect(JSON.parse(text.split("data: ")[1])).toEqual({
      ...failed,
      response: { ...failed.response, error: { code: "slow_down", message: "busy" } },
    });
  });

  it.each([
    [
      "without a type of its own ends with one, its fields at the top level",
      { code: "slow_down" },
      { code: "slow_down", message: "busy" },
    ],
    [
      "with a type of its own ends with one, its fields at the top level and under error",
      { type: "server_error", code: "slow_down" },
      {
        code: "slow_down",
        message: "busy",
        error: { type: "server_error", code: "slow_down", message: "busy" },
      },
    ],
  ])("that fails with two error events %s", async (_case, error, fields) => {
    const { source, stream } = provider();
    const first = { type: "error", sequence_number: 3, code: null, message: "busy" };
    const second = { type: "error", error };
    send(source, `data: ${JSON.stringify(first)}\n\ndata: ${JSON.stringify(second)}\n\n`);
    source.close();

    const text = await new Response(stream).text();

    expect(text.match(/^event: .+$/gm)).toEqual(["event: error"]);
    expect(JSON.parse(text.split("data: ")[1])).toEqual({
      type: "error",
      sequence_number: 3,
      ...fields,
    });
  });

  it("whose provider stays connected after an error event ends with that error", async () => {
    const { source, stream, cancel } = provider();
    send(source, ERROR_EVENT);
    const text = new Response(stream).text();
    await vi.runAllTimersAsync();

    expect(await text).toBe(ERROR_EVENT);
    expect(cancel).toHaveBeenCalled();
  });

  it("whose connection breaks after an error event ends with that error", async () => {
    const { source, stream } = provider();
    send(source, ERROR_EVENT);
    const text = new Response(stream).text();
    await vi.advanceTimersByTimeAsync(0);
    source.error(new Error("connection reset"));

    expect(await text).toBe(ERROR_EVENT);
  });

  it("whose connection breaks without an error event breaks too", async () => {
    const { source, stream } = provider();
    source.error(new Error("connection reset"));

    await expect(new Response(stream).text()).rejects.toThrow("connection reset");
  });

  it("is given up at the provider when the client leaves", async () => {
    const { stream, cancel } = provider();
    await stream.cancel("client left");

    expect(cancel).toHaveBeenCalledWith("client left");
  });
});
