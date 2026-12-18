import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it, expect, beforeAll, afterAll, vi } from "vite-plus/test";
import { extractRequestConfig } from "../../open-sse/handlers/chatCore/requestDetail.js";

const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "regent-client-req-"));
let saveRequestDetail;
let flushRequestDetails;
let getRequestDetailById;

beforeAll(async () => {
  vi.stubEnv("DATA_DIR", tempDir);
  vi.resetModules();
  const { updateSettings } = await import("../../src/lib/db/repos/settingsRepo.js");
  await updateSettings({
    enableObservability: true,
    observabilityBatchSize: 1,
    observabilityMaxJsonSize: 50,
  });
  const repo = await import("../../src/lib/db/repos/requestDetailsRepo.js");
  saveRequestDetail = repo.saveRequestDetail;
  flushRequestDetails = repo.flushRequestDetails;
  getRequestDetailById = repo.getRequestDetailById;
});

afterAll(() => {
  vi.unstubAllEnvs();
  fs.rmSync(tempDir, { recursive: true, force: true });
});

describe("client request content in request detail", () => {
  it("keeps Responses input and instructions", () => {
    const input = [
      { type: "message", role: "user", content: [{ type: "input_text", text: "hi" }] },
    ];
    const config = extractRequestConfig(
      {
        model: "p/m",
        input,
        instructions: "be brief",
        max_output_tokens: 64,
        previous_response_id: "resp_1",
      },
      true,
    );
    expect(config.input).toEqual(input);
    expect(config.instructions).toBe("be brief");
    expect(config.max_output_tokens).toBe(64);
    expect(config.previous_response_id).toBe("resp_1");
    expect(config).not.toHaveProperty("messages");
  });

  it("keeps a string Responses input", () => {
    expect(extractRequestConfig({ model: "p/m", input: "hello" }, false).input).toBe("hello");
  });

  it("keeps Claude system alongside messages", () => {
    const system = [{ type: "text", text: "sys" }];
    const messages = [{ role: "user", content: "hi" }];
    const config = extractRequestConfig(
      { model: "p/m", system, messages, stop_sequences: ["X"] },
      true,
    );
    expect(config.system).toEqual(system);
    expect(config.messages).toEqual(messages);
    expect(config.stop_sequences).toEqual(["X"]);
  });

  it("keeps Gemini contents and systemInstruction", () => {
    const contents = [{ role: "user", parts: [{ text: "hi" }] }];
    const systemInstruction = { parts: [{ text: "sys" }] };
    const config = extractRequestConfig({ contents, systemInstruction }, false);
    expect(config.contents).toEqual(contents);
    expect(config.systemInstruction).toEqual(systemInstruction);
  });

  it("leaves chat completions unchanged", () => {
    const messages = [{ role: "user", content: "hi" }];
    expect(extractRequestConfig({ model: "p/m", messages, temperature: 0.2 }, false)).toEqual({
      model: "p/m",
      stream: false,
      messages,
      temperature: 0.2,
    });
  });

  it("does not copy fields outside the allow-list", () => {
    const config = extractRequestConfig(
      { model: "p/m", input: "hi", api_key: "sk-secret", authorization: "Bearer sk-secret" },
      false,
    );
    expect(JSON.stringify(config)).not.toContain("sk-secret");
  });

  it("truncates a large Responses request and keeps regent headers", async () => {
    const body = {
      model: "p/m",
      instructions: "sys",
      input: [
        {
          type: "message",
          role: "user",
          content: [{ type: "input_text", text: "x".repeat(72 * 1024) }],
        },
      ],
    };
    const config = extractRequestConfig(body, true, { "x-regent-pipeline": "a" });
    const id = `responses-large-${Date.now()}`;
    await saveRequestDetail({ id, provider: "openai", model: "p/m", request: config });
    await flushRequestDetails();

    const stored = await getRequestDetailById(id);
    expect(stored).not.toBeNull();
    expect(stored.request._truncated).toBe(true);
    expect(stored.request._originalSize).toBeGreaterThan(72 * 1024);
    expect(stored.request.regentHeaders).toEqual({ "x-regent-pipeline": "a" });
  });

  it("stops without spinning on batch write failure and keeps failed and buffered rows for the next flush", async () => {
    let rejectFirstAdapter;
    let adapterCalls = 0;
    const insertedIds = [];
    const fakeDb = {
      transaction(fn) {
        fn();
      },
      run(sql, params) {
        if (sql.startsWith("INSERT INTO requestDetails")) insertedIds.push(params[0]);
      },
      get() {
        return { c: insertedIds.length };
      },
    };
    const getAdapter = vi.fn(() => {
      adapterCalls += 1;
      if (adapterCalls === 1) {
        return new Promise((_, reject) => {
          rejectFirstAdapter = reject;
        });
      }
      return Promise.resolve(fakeDb);
    });

    vi.resetModules();
    vi.doMock("../../src/lib/db/repos/settingsRepo.js", () => ({
      getSettings: async () => ({ enableObservability: true, observabilityBatchSize: 1 }),
    }));
    vi.doMock("../../src/lib/db/driver.js", () => ({ getAdapter }));
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});

    try {
      const repo = await import("../../src/lib/db/repos/requestDetailsRepo.js");
      await repo.saveRequestDetail({ id: "fail-1", provider: "openai", model: "p/m", request: {} });
      await repo.saveRequestDetail({
        id: "leftover-2",
        provider: "openai",
        model: "p/m",
        request: {},
      });

      const flushDone = repo.flushRequestDetails();
      rejectFirstAdapter(new Error("disk full"));
      await flushDone;

      expect(getAdapter).toHaveBeenCalledTimes(1);
      expect(insertedIds).toEqual([]);

      await repo.flushRequestDetails();

      expect(getAdapter).toHaveBeenCalledTimes(2);
      expect(insertedIds).toEqual(["fail-1", "leftover-2"]);
    } finally {
      errorSpy.mockRestore();
      vi.doUnmock("../../src/lib/db/driver.js");
      vi.doUnmock("../../src/lib/db/repos/settingsRepo.js");
      vi.resetModules();
    }
  });
});
