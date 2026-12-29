import { describe, expect, it } from "vite-plus/test";
import {
  createDisconnectAwareStream,
  pipeWithDisconnect,
  createStreamController,
} from "../../open-sse/utils/streamHandler.js";
import { buildAbortedResponsesTerminalBytes } from "../../open-sse/utils/responsesStreamHelpers.js";
import { buildStreamErrorBytes } from "../../open-sse/utils/streamHelpers.js";
import { FORMATS } from "../../open-sse/translator/formats.js";
import { settleUnderFakeClock } from "./helpers/fakeClock.js";

function makeController() {
  let connected = true;
  return {
    signal: new AbortController().signal,
    startTime: Date.now(),
    isConnected: () => connected,
    handleComplete: () => {
      connected = false;
    },
    handleError: () => {
      connected = false;
    },
    handleDisconnect: () => {
      connected = false;
    },
    abort: () => {
      connected = false;
    },
  };
}

async function readAll(stream) {
  const reader = stream.getReader();
  const decoder = new TextDecoder();
  let text = "";
  while (true) {
    const { value, done } = await reader.read();
    if (done) break;
    text += decoder.decode(value, { stream: true });
  }
  text += decoder.decode();
  return text;
}

describe("Responses abort terminal synthesis", () => {
  it("emits response.failed and [DONE] when upstream errors", async () => {
    const upstream = new ReadableStream({
      start(controller) {
        controller.enqueue(new TextEncoder().encode("event: response.created\ndata: {}\n\n"));
        controller.error(new Error("stream stall timeout"));
      },
    });

    const out = createDisconnectAwareStream(
      { readable: upstream, writable: { getWriter: () => ({ abort: () => Promise.resolve() }) } },
      makeController(),
      buildAbortedResponsesTerminalBytes,
    );

    const text = await readAll(out);
    expect(text).toContain("event: response.failed");
    expect(text).toContain("data: [DONE]");
  });

  it("does not synthesize terminal for non-Responses streams when callback is null", async () => {
    const upstream = new ReadableStream({
      start(controller) {
        controller.enqueue(new TextEncoder().encode("data: hi\n\n"));
        controller.error(new Error("socket hang up"));
      },
    });

    const out = createDisconnectAwareStream(
      { readable: upstream, writable: { getWriter: () => ({ abort: () => Promise.resolve() }) } },
      makeController(),
      null,
    );

    const text = await readAll(out);
    expect(text).not.toContain("response.failed");
    expect(text).not.toContain("[DONE]");
  });
});

describe("buildStreamErrorBytes", () => {
  const jsonOf = (sse) => JSON.parse(sse.match(/^data: (\{.*\})$/m)[1]);
  const textOf = (bytes) => new TextDecoder().decode(bytes);

  it("returns Uint8Array bytes", () => {
    expect(buildStreamErrorBytes(504, "x", FORMATS.OPENAI)).toBeInstanceOf(Uint8Array);
  });

  it("emits error frame then [DONE] for OpenAI clients", () => {
    const out = textOf(buildStreamErrorBytes(504, "stream stall timeout", FORMATS.OPENAI));
    expect(out).toContain('data: {"error"');
    expect(out.indexOf("data: [DONE]")).toBeGreaterThan(out.indexOf('data: {"error"'));
    expect(jsonOf(out).error).toEqual({
      message: "stream stall timeout",
      type: "server_error",
      code: "gateway_timeout",
    });
  });

  it("emits event: error without [DONE] for Claude clients", () => {
    const out = textOf(buildStreamErrorBytes(504, "stream stall timeout", FORMATS.CLAUDE));
    expect(out).toContain("event: error\n");
    expect(out).not.toContain("[DONE]");
    expect(jsonOf(out)).toMatchObject({
      type: "error",
      error: { message: "stream stall timeout" },
    });
  });

  it("emits response.failed then [DONE] for Responses clients", () => {
    const out = textOf(
      buildStreamErrorBytes(504, "stream stall timeout", FORMATS.OPENAI_RESPONSES),
    );
    expect(out).toContain("event: response.failed\n");
    expect(out).toMatch(/data: \[DONE\]\n\n$/);
    expect(jsonOf(out)).toMatchObject({
      type: "response.failed",
      response: { status: "failed", error: { message: "stream stall timeout" } },
    });
  });
});

describe("stall abort through pipeWithDisconnect", () => {
  it("delivers the error frame and closes the stream on stall timeout", async () => {
    await settleUnderFakeClock(async () => {
      const ctrl = createStreamController({ provider: "ollama", model: "test" });
      const upstream = new ReadableStream({
        start(controller) {
          controller.enqueue(new TextEncoder().encode("data: hi\n\n"));
          ctrl.signal.addEventListener("abort", () => controller.error(new Error("aborted")), {
            once: true,
          });
        },
      });

      let seen = null;
      const out = pipeWithDisconnect(
        { body: upstream },
        new TransformStream(),
        ctrl,
        (message) => {
          seen = message;
          return buildStreamErrorBytes(504, message, FORMATS.OPENAI);
        },
        50,
      );

      const text = await readAll(out);
      expect(seen).toBe("stream stall timeout");
      expect(text).toContain('"stream stall timeout"');
      expect(text).toContain("data: [DONE]");
    });
  });
});
