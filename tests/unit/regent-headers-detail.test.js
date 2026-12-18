import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it, expect, beforeAll, afterAll, vi } from "vite-plus/test";
import { pickRegentHeaders, extractRequestConfig } from "../../open-sse/handlers/chatCore/requestDetail.js";

const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "regent-hdr-detail-"));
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
    observabilityMaxJsonSize: 1,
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

describe("regent headers in request detail", () => {
  it("keeps only x-regent-* / x-9router-* headers", () => {
    const h = pickRegentHeaders({
      Authorization: "Bearer x",
      "X-Regent-Pipeline": "a",
      "x-9router-token-saver": "off",
      accept: "*/*",
    });
    expect(h).toEqual({ "x-regent-pipeline": "a", "x-9router-token-saver": "off" });
  });

  it("adds them to the stored request only when present", () => {
    expect(extractRequestConfig({ messages: [] }, false).regentHeaders).toBeUndefined();
    expect(extractRequestConfig({ messages: [] }, false, { "x-regent-time": "1" }).regentHeaders).toEqual({
      "x-regent-time": "1",
    });
  });

  it("survives truncation of a large stored request", async () => {
    const largeId = `regent-hdr-large-${Date.now()}`;
    const smallId = `regent-hdr-small-${Date.now()}`;
    await saveRequestDetail({
      id: largeId,
      provider: "openai",
      model: "gpt-4.1",
      request: {
        messages: [{ role: "user", content: "x".repeat(2000) }],
        regentHeaders: { "x-regent-pipeline": "a" },
      },
    });
    await saveRequestDetail({
      id: smallId,
      provider: "openai",
      model: "gpt-4.1",
      request: { messages: [] },
    });

    await flushRequestDetails();

    const storedLarge = await getRequestDetailById(largeId);
    expect(storedLarge).not.toBeNull();
    expect(storedLarge.request._truncated).toBe(true);
    expect(storedLarge.request.regentHeaders).toEqual({ "x-regent-pipeline": "a" });

    const storedSmall = await getRequestDetailById(smallId);
    expect(storedSmall).not.toBeNull();
    expect(storedSmall.request).toEqual({ messages: [] });
  });
});
