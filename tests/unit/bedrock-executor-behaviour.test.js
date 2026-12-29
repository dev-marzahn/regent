import * as fc from "fast-check";
import { describe, expect, it, vi } from "vite-plus/test";
import { PROVIDERS } from "../../open-sse/config/providers.js";
import { getProviderModels, isValidModel } from "../../open-sse/config/providerModels.js";
import { BedrockExecutor } from "../../open-sse/executors/bedrock.js";
import { getExecutor, hasSpecializedExecutor } from "../../open-sse/executors/index.js";
import { getModelInfoCore } from "../../open-sse/services/model.js";
import { encodeEventFrame } from "../../open-sse/utils/awsEventStream.js";
import { redactorFor } from "../../open-sse/utils/maskSecrets.cjs";
import { BEDROCK } from "../../open-sse/config/awsConstants.js";

const MODEL = "us.anthropic.claude-sonnet-4-20250514-v1:0";
const PROFILE_CREDS = {
  providerSpecificData: { profile: "sso", region: "eu-central-1" },
};

function chunkFrame(payload) {
  return encodeEventFrame(
    { ":event-type": BEDROCK.chunkEventName, ":message-type": "event" },
    { bytes: Buffer.from(JSON.stringify(payload)).toString("base64") },
  );
}

function streamOf(...byteChunks) {
  return new ReadableStream({
    start(controller) {
      for (const chunk of byteChunks) controller.enqueue(chunk);
      controller.close();
    },
  });
}

async function readAll(stream) {
  const reader = stream.getReader();
  const decoder = new TextDecoder();
  let out = "";
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    out += decoder.decode(value);
  }
  return out;
}

function flushImmediate() {
  return new Promise((resolve) => setImmediate(resolve));
}

describe("Bedrock provider registration and routing", () => {
  it("registers bedrock (claude wire) and bedrock-xai (openai wire) with BedrockExecutor", async () => {
    expect(PROVIDERS.bedrock?.format).toBe("claude");
    expect(PROVIDERS["bedrock-xai"]?.format ?? "openai").toBe("openai");
    for (const alias of ["bedrock", "br", "bedrock-xai", "brx"]) {
      expect(hasSpecializedExecutor(alias)).toBe(true);
      expect(getExecutor(alias)).toBeInstanceOf(BedrockExecutor);
    }
    expect(getProviderModels("br").length).toBeGreaterThan(0);
    expect(getProviderModels("brx").length).toBeGreaterThan(0);
    expect(isValidModel("br", MODEL)).toBe(true);
    expect(isValidModel("br", "meta.llama3-70b-instruct-v1:0", new Set(["br"]))).toBe(true);
    await expect(getModelInfoCore(`bedrock/${MODEL}`, {})).resolves.toEqual({
      provider: "bedrock",
      model: MODEL,
    });
    await expect(getModelInfoCore("bedrock-xai/us.xai.grok-4.6", {})).resolves.toEqual({
      provider: "bedrock-xai",
      model: "us.xai.grok-4.6",
    });
  });

  it("declares AWS credential form and profile exemption on every Bedrock dashboard entry", async () => {
    const { AI_PROVIDERS } = await import("@/shared/constants/providers");
    const bedrockEntries = Object.values(AI_PROVIDERS).filter((p) =>
      String(p.id || "").startsWith("bedrock"),
    );
    expect(bedrockEntries.length).toBeGreaterThanOrEqual(2);
    for (const entry of bedrockEntries) {
      expect(entry.credentialForm).toBe("aws");
      expect(entry.apiKeyOptionalWith).toBe("profile");
    }
  });
});

describe("Bedrock request shaping and model family guards", () => {
  const executor = getExecutor("bedrock");
  const xai = getExecutor("bedrock-xai");

  it("builds regional invoke URLs with escaped colons and env/default region fallback", () => {
    expect(executor.buildUrl(MODEL, true, 0, PROFILE_CREDS)).toBe(
      "https://bedrock-runtime.eu-central-1.amazonaws.com/model/us.anthropic.claude-sonnet-4-20250514-v1%3A0/invoke-with-response-stream",
    );
    expect(executor.buildUrl(MODEL, false, 0, PROFILE_CREDS)).toMatch(/\/invoke$/);

    const prevRegion = process.env.AWS_REGION;
    const prevDefault = process.env.AWS_DEFAULT_REGION;
    try {
      process.env.AWS_REGION = "ap-northeast-1";
      expect(executor.buildUrl(MODEL, true, 0, { providerSpecificData: {} })).toContain(
        "bedrock-runtime.ap-northeast-1.",
      );
      delete process.env.AWS_REGION;
      delete process.env.AWS_DEFAULT_REGION;
      expect(executor.buildUrl(MODEL, true, 0, { providerSpecificData: {} })).toContain(
        `bedrock-runtime.${BEDROCK.defaultRegion}.`,
      );
    } finally {
      if (prevRegion === undefined) delete process.env.AWS_REGION;
      else process.env.AWS_REGION = prevRegion;
      if (prevDefault === undefined) delete process.env.AWS_DEFAULT_REGION;
      else process.env.AWS_DEFAULT_REGION = prevDefault;
    }
  });

  it("rejects malformed regions that could redirect the host", async () => {
    await fc.assert(
      fc.property(fc.constantFrom("evil.com/x", "foo@evil.com"), (region) => {
        expect(() =>
          executor.buildUrl(MODEL, true, 0, { providerSpecificData: { region } }),
        ).toThrow(/Invalid AWS region/);
      }),
    );
  });

  it("enforces model family boundaries on bedrock and bedrock-xai", async () => {
    await fc.assert(
      fc.property(
        fc.constantFrom(
          "us.anthropic.claude-opus-5",
          "global.anthropic.claude-sonnet-5",
          "us.anthropic.claude-sonnet-4-5-20250929-v1:0",
          "anthropic.claude-3-haiku-20240307-v1:0",
        ),
        (id) => {
          expect(() => executor.buildUrl(id, true, 0, PROFILE_CREDS)).not.toThrow();
          expect(() => xai.buildUrl(id, true, 0, PROFILE_CREDS)).toThrow(
            /not supported by the bedrock-xai/,
          );
        },
      ),
    );
    await fc.assert(
      fc.property(
        fc.constantFrom(
          "amazon.nova-pro-v1:0",
          "meta.llama3-70b-instruct-v1:0",
          "mistral.mistral-large-2407-v1:0",
          "us.xai.grok-4.6",
        ),
        (id) => {
          expect(() => executor.buildUrl(id, true, 0, PROFILE_CREDS)).toThrow(
            /not supported by the bedrock/,
          );
        },
      ),
    );
    expect(() => xai.buildUrl("us.xai.grok-4.6", true, 0, PROFILE_CREDS)).not.toThrow();
  });

  it("shapes Claude bodies with Bedrock anthropic_version and leaves xAI bodies without it", () => {
    const claudeBody = executor.transformRequest(
      MODEL,
      {
        model: MODEL,
        stream: true,
        anthropic_version: "2023-06-01",
        messages: [{ role: "user", content: "hi" }],
        max_tokens: 8,
      },
      true,
      PROFILE_CREDS,
    );
    expect(claudeBody).not.toHaveProperty("model");
    expect(claudeBody).not.toHaveProperty("stream");
    expect(claudeBody.anthropic_version).toBe(BEDROCK.anthropicVersion);
    expect(claudeBody.max_tokens).toBe(8);

    const xaiBody = xai.transformRequest(
      "us.xai.grok-4.6",
      {
        model: "us.xai.grok-4.6",
        stream: true,
        messages: [{ role: "user", content: "hi" }],
        max_tokens: 2000,
      },
      true,
      PROFILE_CREDS,
    );
    expect(xaiBody).not.toHaveProperty("anthropic_version");
    expect(xaiBody).not.toHaveProperty("model");
    expect(xaiBody).not.toHaveProperty("stream");
    expect(xaiBody.max_tokens).toBe(2000);
  });
});

describe("Bedrock EventStream to SSE", () => {
  const executor = getExecutor("bedrock");
  const xai = getExecutor("bedrock-xai");

  it("unwraps Claude chunks across split network frames and skips unknown event types with a warning", async () => {
    const splitFrame = chunkFrame({
      type: "content_block_delta",
      delta: { type: "text_delta", text: "Hi" },
    });
    const cut = Math.floor(splitFrame.length / 2);
    const unknown = encodeEventFrame(
      { ":event-type": "metadata", ":message-type": "event" },
      { anything: true },
    );
    const log = { warn: vi.fn(), error: vi.fn() };

    const sse = await readAll(
      executor.eventStreamToSse(
        streamOf(
          chunkFrame({ type: "message_start", message: { id: "msg_1" } }),
          splitFrame.slice(0, cut),
          splitFrame.slice(cut),
          unknown,
          chunkFrame({ type: "message_stop" }),
        ),
        log,
      ),
    );

    expect(log.warn).toHaveBeenCalledWith("BEDROCK", expect.stringContaining('"metadata"'));
    expect(log.error).not.toHaveBeenCalled();
    expect(sse).toContain("event: message_start");
    expect(sse).toContain('"text":"Hi"');
    expect(sse).toContain("event: message_stop");
    expect(sse).not.toContain("event: error");
  });

  it("logs and passes on an exception without the credentials", async () => {
    const secret = "invented-aws-secret";
    const log = { error: vi.fn() };
    const exception = encodeEventFrame(
      { ":message-type": "exception", ":exception-type": "accessDeniedException" },
      { message: `denied ${secret}` },
    );
    const redact = redactorFor({ apiKey: secret });
    const sse = await readAll(executor.eventStreamToSse(streamOf(exception), log, redact));

    expect(sse).toContain("denied [REDACTED]");
    expect(log.error).toHaveBeenCalledWith(
      "BEDROCK",
      expect.stringContaining("denied [REDACTED]"),
    );
  });

  it("surfaces exception, truncated, corrupted, empty-payload, and missing-type frames as single errors", async () => {
    const exception = encodeEventFrame(
      { ":message-type": "exception", ":exception-type": "throttlingException" },
      { message: "Too many tokens, please wait" },
    );
    const excSse = await readAll(
      executor.eventStreamToSse(
        streamOf(chunkFrame({ type: "message_start", message: {} }), exception),
      ),
    );
    expect(excSse).toContain("event: error");
    expect(excSse).toContain("throttlingException");
    expect(excSse).toContain("Too many tokens, please wait");

    const frame = chunkFrame({
      type: "content_block_delta",
      delta: { type: "text_delta", text: "x" },
    });
    const midSse = await readAll(
      executor.eventStreamToSse(streamOf(frame.slice(0, frame.length - 4))),
    );
    expect(midSse).toContain("ended mid-frame");

    const corrupted = Uint8Array.from(chunkFrame({ type: "message_stop" }));
    corrupted[corrupted.length - 2] ^= 0xff;
    const crcSse = await readAll(executor.eventStreamToSse(streamOf(corrupted)));
    expect(crcSse).toContain("CRC mismatch");

    const truncSse = await readAll(
      executor.eventStreamToSse(
        streamOf(
          chunkFrame({ type: "message_start", message: {} }),
          chunkFrame({ type: "content_block_delta", delta: { type: "text_delta", text: "half" } }),
        ),
      ),
    );
    expect(truncSse).toContain("message_stop");
    expect(truncSse.match(/^event: error$/gm)?.length).toBe(1);

    const emptyPayload = encodeEventFrame(
      { ":event-type": BEDROCK.chunkEventName, ":message-type": "event" },
      {},
    );
    expect(await readAll(executor.eventStreamToSse(streamOf(emptyPayload)))).toContain(
      "no payload bytes",
    );
    expect(
      await readAll(executor.eventStreamToSse(streamOf(chunkFrame({ delta: "orphan" })))),
    ).toContain("no type");
  });

  it("cancels and releases the upstream reader on frame error and client disconnect", async () => {
    const exception = encodeEventFrame(
      { ":message-type": "exception", ":exception-type": "throttlingException" },
      { message: "slow down" },
    );
    let errCancelled = false;
    const errUpstream = new ReadableStream({
      start(controller) {
        controller.enqueue(exception);
      },
      cancel() {
        errCancelled = true;
      },
    });
    expect(await readAll(executor.eventStreamToSse(errUpstream))).toContain("throttlingException");
    await flushImmediate();
    expect(errCancelled).toBe(true);
    expect(errUpstream.locked).toBe(false);

    const logged = [];
    let discCancelled = false;
    const discUpstream = new ReadableStream({
      start(controller) {
        controller.enqueue(chunkFrame({ type: "message_start", message: {} }));
      },
      cancel() {
        discCancelled = true;
      },
    });
    const reader = executor
      .eventStreamToSse(discUpstream, { error: (_t, m) => logged.push(m), debug: () => {} })
      .getReader();
    await reader.read();
    await reader.cancel("client went away");
    await flushImmediate();
    expect(logged).toEqual([]);
    expect(discCancelled).toBe(true);
    expect(discUpstream.locked).toBe(false);
  });

  it("streams OpenAI wire chunks for bedrock-xai and flags truncation or missing choices", async () => {
    const okSse = await readAll(
      xai.eventStreamToSse(
        streamOf(
          chunkFrame({
            choices: [{ index: 0, delta: { role: "assistant" }, finish_reason: null }],
          }),
          chunkFrame({ choices: [{ index: 0, delta: { content: "GROK" }, finish_reason: null }] }),
          chunkFrame({ choices: [{ index: 0, delta: {}, finish_reason: "stop" }] }),
        ),
      ),
    );
    expect(okSse).toContain('"content":"GROK"');
    expect(okSse).not.toContain("event: ");
    expect(okSse).toContain("data: [DONE]");
    expect(okSse).not.toContain('"error"');

    const trunc = await readAll(
      xai.eventStreamToSse(
        streamOf(
          chunkFrame({ choices: [{ index: 0, delta: { content: "half" }, finish_reason: null }] }),
        ),
      ),
    );
    expect(trunc).toContain("finish_reason");
    expect(trunc).toContain("error");

    const bad = await readAll(xai.eventStreamToSse(streamOf(chunkFrame({ id: "x" }))));
    expect(bad).toContain("`choices` array");
  });
});
