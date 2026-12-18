import { describe, it, expect, beforeEach, afterEach, vi } from "vite-plus/test";
import { getProviderModels, PROVIDER_ID_TO_ALIAS } from "open-sse/config/providerModels.js";
import { pingModelByKind } from "@/app/api/models/test/ping.js";

const mocks = vi.hoisted(() => ({
  getProviderConnectionById: vi.fn(),
  getApiKeys: vi.fn(),
  getConsistentMachineId: vi.fn(),
}));

vi.mock("@/lib/localDb", () => ({
  getProviderConnectionById: mocks.getProviderConnectionById,
  getApiKeys: mocks.getApiKeys,
}));
vi.mock("@/shared/utils/machineId", () => ({
  getConsistentMachineId: mocks.getConsistentMachineId,
}));
vi.mock("next/server", () => ({
  NextResponse: {
    json(body, init = {}) {
      return new Response(JSON.stringify(body), {
        status: init.status || 200,
        headers: { "Content-Type": "application/json" },
      });
    },
  },
}));

const originalFetch = global.fetch;

describe("image model ping routing", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.getProviderConnectionById.mockResolvedValue({ id: "conn-hf", provider: "huggingface" });
    mocks.getApiKeys.mockResolvedValue([{ key: "sk-internal", isActive: true }]);
    mocks.getConsistentMachineId.mockResolvedValue("cli-token");
    global.fetch = vi.fn(async (url) => {
      if (String(url).includes("/api/v1/images/generations")) {
        return new Response(JSON.stringify({ created: 1, data: [{ b64_json: "abc" }] }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }
      return new Response(
        JSON.stringify({ choices: [{ message: { role: "assistant", content: "ok" } }] }),
        {
          status: 200,
          headers: { "Content-Type": "application/json" },
        },
      );
    });
  });

  afterEach(() => {
    global.fetch = originalFetch;
  });

  it("routes image-kind models to /api/v1/images/generations and tags HuggingFace FLUX as image", async () => {
    const alias = PROVIDER_ID_TO_ALIAS.huggingface;
    expect(alias).toBeTruthy();
    const flux = getProviderModels(alias).find((m) => m.id === "black-forest-labs/FLUX.1-schnell");
    expect(flux?.kind).toBe("image");

    const res = await pingModelByKind(
      `${alias}/black-forest-labs/FLUX.1-schnell`,
      "image",
      "http://localhost:20128",
      { "Content-Type": "application/json" },
    );
    expect(res.ok).toBe(true);
    expect(global.fetch).toHaveBeenCalledWith(
      "http://localhost:20128/api/v1/images/generations",
      expect.objectContaining({ method: "POST" }),
    );
  });

  it("test-models route sends HuggingFace image models to /api/v1/images/generations and reports results", async () => {
    const { POST } = await import("../../src/app/api/providers/[id]/test-models/route.js");
    const res = await POST(
      new Request("http://localhost/api/providers/conn-hf/test-models", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
      }),
      { params: Promise.resolve({ id: "conn-hf" }) },
    );
    const body = await res.json();
    expect(body.provider).toBe("huggingface");
    expect(body.results.some((r) => r.modelId === "black-forest-labs/FLUX.1-schnell" && r.ok)).toBe(
      true,
    );
    expect(global.fetch).toHaveBeenCalledWith(
      expect.stringContaining("/api/v1/images/generations"),
      expect.objectContaining({ method: "POST" }),
    );
  });
});
