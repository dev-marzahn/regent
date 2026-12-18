import { describe, expect, it, vi } from "vite-plus/test";
import { handleFusionChat } from "../../open-sse/services/combo.js";
import { settleUnderFakeClock } from "./helpers/fakeClock.js";

const log = { info: () => {}, warn: () => {}, debug: () => {}, error: () => {} };

function okResponse(content) {
  const json = { choices: [{ message: { role: "assistant", content } }] };
  const make = () => ({ ok: true, status: 200, clone: make, json: async () => json });
  return make();
}

function errResponse(status = 500) {
  const make = () => ({
    ok: false,
    status,
    clone: make,
    json: async () => ({ error: { message: "boom" } }),
  });
  return make();
}

describe("fusion combo", () => {
  it("answers directly with a single-model panel", async () => {
    const handleSingleModel = vi.fn(async () => okResponse("solo"));
    await handleFusionChat({
      body: { messages: [{ role: "user", content: "hi" }] },
      models: ["p/only"],
      handleSingleModel,
      log,
    });
    expect(handleSingleModel).toHaveBeenCalledTimes(1);
    expect(handleSingleModel.mock.calls[0][1]).toBe("p/only");
  });

  it("fans out to the panel, strips tools and stream_options, then routes synthesis to the judge", async () => {
    const seen = [];
    const handleSingleModel = vi.fn(async (_body, model) => {
      seen.push(model);
      if (model === "p/judge") return okResponse("FINAL");
      return okResponse(`ans-${model}`);
    });

    const res = await handleFusionChat({
      body: {
        messages: [{ role: "user", content: "Q" }],
        stream: true,
        stream_options: { include_usage: true },
        tools: [{ name: "x" }],
      },
      models: ["p/a", "p/b", "p/c"],
      handleSingleModel,
      log,
      judgeModel: "p/judge",
    });

    expect(handleSingleModel).toHaveBeenCalledTimes(4);
    expect(seen.slice(0, 3).sort((a, b) => a.localeCompare(b))).toEqual(["p/a", "p/b", "p/c"]);
    expect(seen[3]).toBe("p/judge");

    for (const [body, , isPanel] of handleSingleModel.mock.calls.filter(
      ([, m]) => m !== "p/judge",
    )) {
      expect(body.stream).toBe(false);
      expect(body.stream_options).toBeUndefined();
      expect(body.tools).toBeUndefined();
      expect(isPanel).toBe(true);
    }

    const [judgeBody, , isPanel] = handleSingleModel.mock.calls.find(([, m]) => m === "p/judge");
    const judgeText = judgeBody.messages.at(-1).content;
    expect(judgeText).toContain("ans-p/a");
    expect(judgeText).toContain("ans-p/b");
    expect(judgeText).toContain("ans-p/c");
    expect(judgeText).toContain("Source 1");
    expect(judgeBody.stream).toBe(true);
    expect(isPanel).toBeUndefined();
    expect(res.ok).toBe(true);
  });

  it("defaults the judge to the first panel model when none is set", async () => {
    const seen = [];
    const handleSingleModel = vi.fn(async (_body, model) => {
      seen.push(model);
      return okResponse(`ans-${model}`);
    });
    await handleFusionChat({
      body: { messages: [{ role: "user", content: "Q" }] },
      models: ["p/first", "p/second"],
      handleSingleModel,
      log,
    });
    expect(seen.at(-1)).toBe("p/first");
  });

  it("proceeds on quorum after the grace window without waiting for a straggler", async () => {
    const handleSingleModel = vi.fn((_body, model) => {
      if (model === "p/slow") {
        return new Promise((resolve) => {
          setTimeout(() => resolve(okResponse("slow")), 5000);
        });
      }
      if (model === "p/judge") return Promise.resolve(okResponse("FINAL"));
      return Promise.resolve(okResponse(`fast-${model}`));
    });

    await settleUnderFakeClock(
      () =>
        handleFusionChat({
          body: { messages: [{ role: "user", content: "Q" }] },
          models: ["p/x", "p/y", "p/slow"],
          handleSingleModel,
          log,
          judgeModel: "p/judge",
          tuning: { minPanel: 2, stragglerGraceMs: 50, panelHardTimeoutMs: 10000 },
        }),
      100,
    );

    const judgeCall = handleSingleModel.mock.calls.find(([, m]) => m === "p/judge");
    const judgeText = judgeCall[0].messages.at(-1).content;
    expect(judgeText).toContain("fast-p/x");
    expect(judgeText).toContain("fast-p/y");
    expect(judgeText).not.toContain("slow");
  });

  it("returns the lone survivor directly when only one panel model succeeds", async () => {
    const handleSingleModel = vi.fn(async (_body, model) =>
      model === "p/ok" ? okResponse("lone") : errResponse(500),
    );
    await handleFusionChat({
      body: { messages: [{ role: "user", content: "Q" }] },
      models: ["p/ok", "p/bad"],
      handleSingleModel,
      log,
      judgeModel: "p/judge",
      tuning: { minPanel: 2, stragglerGraceMs: 50, panelHardTimeoutMs: 5000 },
    });
    expect(handleSingleModel.mock.calls.some(([, m]) => m === "p/judge")).toBe(false);
  });

  it("returns 503 when the whole panel fails", async () => {
    const handleSingleModel = vi.fn(async () => errResponse(500));
    const res = await handleFusionChat({
      body: { messages: [{ role: "user", content: "Q" }] },
      models: ["p/a", "p/b"],
      handleSingleModel,
      log,
      tuning: { minPanel: 2, stragglerGraceMs: 50, panelHardTimeoutMs: 5000 },
    });
    expect(res.status).toBe(503);
  });

  it("flattens OpenAI tool history into prose for panel calls while keeping judge history intact", async () => {
    const handleSingleModel = vi.fn(async () => okResponse("ans"));
    await handleFusionChat({
      body: {
        messages: [
          { role: "user", content: "find files" },
          {
            role: "assistant",
            content: "",
            tool_calls: [{ id: "c1", type: "function", function: { name: "find" } }],
          },
          { role: "tool", tool_call_id: "c1", content: "['a.js']" },
          { role: "user", content: "describe it" },
        ],
        tools: [{ type: "function" }],
      },
      models: ["p/a", "p/b"],
      handleSingleModel,
      log,
      judgeModel: "p/judge",
    });

    const panelCalls = handleSingleModel.mock.calls.filter(([, , isPanel]) => isPanel === true);
    expect(panelCalls).toHaveLength(2);
    for (const [panelBody] of panelCalls) {
      expect(panelBody.tools).toBeUndefined();
      expect(panelBody.messages).toHaveLength(4);
      expect(panelBody.messages[0]).toEqual({ role: "user", content: "find files" });
      expect(panelBody.messages[1].tool_calls).toBeUndefined();
      expect(panelBody.messages[1].content).toContain("find");
      expect(panelBody.messages[2].role).toBe("assistant");
      expect(panelBody.messages[2].content).toContain("['a.js']");
      expect(panelBody.messages[3]).toEqual({ role: "user", content: "describe it" });
    }

    const judgeCall = handleSingleModel.mock.calls.find(([, m]) => m === "p/judge");
    expect(judgeCall).toBeDefined();
    expect(judgeCall[0].messages).toHaveLength(5);
    expect(judgeCall[0].messages[1].tool_calls).toBeDefined();
    expect(judgeCall[0].messages[2].role).toBe("tool");
  });

  it("flattens Anthropic tool_use and tool_result blocks in arrays", async () => {
    const handleSingleModel = vi.fn(async () => okResponse("ans"));
    await handleFusionChat({
      body: {
        messages: [
          { role: "user", content: "do it" },
          {
            role: "assistant",
            content: [
              { type: "text", text: "ok" },
              { type: "tool_use", id: "t1", name: "run" },
            ],
          },
          {
            role: "user",
            content: [{ type: "tool_result", tool_use_id: "t1", content: "done" }],
          },
        ],
        tools: [{ name: "run", description: "d" }],
      },
      models: ["p/a", "p/b"],
      handleSingleModel,
      log,
      judgeModel: "p/judge",
    });

    const panelCalls = handleSingleModel.mock.calls.filter(([, , isPanel]) => isPanel === true);
    expect(panelCalls).toHaveLength(2);
    const panelBody = panelCalls[0][0];
    expect(panelBody.tools).toBeUndefined();
    expect(panelBody.messages).toHaveLength(3);
    expect(panelBody.messages[1].content).toBe("ok\n[Called tools: run]");
    expect(panelBody.messages[2].content).toBe("[Tool result: done]");
  });
});

describe("fusion combo: client disconnect", () => {
  const body = { messages: [{ role: "user", content: "Q" }] };

  it("does not launch anything when the client is already gone", async () => {
    const ctrl = new AbortController();
    ctrl.abort();
    const handleSingleModel = vi.fn(async () => okResponse("x"));
    const res = await handleFusionChat({
      body,
      models: ["p/a", "p/b"],
      handleSingleModel,
      log,
      signal: ctrl.signal,
    });
    expect(res.status).toBe(499);
    expect(handleSingleModel).not.toHaveBeenCalled();
  });

  it("passes the signal to every panel call", async () => {
    const ctrl = new AbortController();
    const handleSingleModel = vi.fn(async (_b, m) => okResponse(`ans-${m}`));
    await handleFusionChat({
      body,
      models: ["p/a", "p/b"],
      handleSingleModel,
      log,
      judgeModel: "p/j",
      signal: ctrl.signal,
    });
    const panel = handleSingleModel.mock.calls.filter(([, m]) => m !== "p/j");
    expect(panel).toHaveLength(2);
    for (const call of panel) expect(call[3]).toBe(ctrl.signal);
  });

  it("stops fan-out on abort, skips the judge, and releases late panel responses", async () => {
    const ctrl = new AbortController();
    const cancelled = [];
    const resolvers = new Map();
    const handleSingleModel = vi.fn((_b, m) => {
      const pending = new Promise((resolve) => {
        resolvers.set(m, resolve);
      });
      if (resolvers.size === 2) {
        queueMicrotask(() => ctrl.abort());
      }
      return pending;
    });

    const res = await handleFusionChat({
      body,
      models: ["p/a", "p/b"],
      handleSingleModel,
      log,
      judgeModel: "p/j",
      signal: ctrl.signal,
    });

    expect(res.status).toBe(499);
    expect(handleSingleModel.mock.calls.map(([, m]) => m)).toEqual(["p/a", "p/b"]);

    for (const [m, resolve] of resolvers.entries()) {
      resolve({
        ok: true,
        status: 200,
        clone() {
          return this;
        },
        json: async () => ({ choices: [{ message: { content: m } }] }),
        body: {
          cancel: async () => {
            cancelled.push(m);
          },
        },
      });
    }
    await new Promise((r) => setImmediate(r));
    expect(cancelled.sort((a, b) => a.localeCompare(b))).toEqual(["p/a", "p/b"]);
  });

  it("skips the judge when abort happens while panel is answering", async () => {
    const ctrl = new AbortController();
    const handleSingleModel = vi.fn(async (_b, m) => {
      if (m === "p/b") ctrl.abort();
      return okResponse(`ans-${m}`);
    });
    const res = await handleFusionChat({
      body,
      models: ["p/a", "p/b"],
      handleSingleModel,
      log,
      judgeModel: "p/j",
      signal: ctrl.signal,
    });
    expect(res.status).toBe(499);
    expect(handleSingleModel.mock.calls.map(([, m]) => m)).not.toContain("p/j");
  });
});
