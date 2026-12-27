import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import { proxyAwareFetch } from "../../open-sse/utils/proxyFetch.js";
import { clearQoderCatalog, resolveQoderModels } from "../../open-sse/services/qoderModels.js";
import { GET as getDashboardModels } from "@/app/api/providers/[id]/models/route.js";

vi.mock("../../open-sse/utils/proxyFetch.js", () => ({
  proxyAwareFetch: vi.fn(),
}));
vi.mock("@/models", () => ({
  getProviderConnectionById: async (id) => ({
    id,
    provider: "qoder",
    accessToken: "test-token",
    providerSpecificData: { userId: "test-user" },
  }),
}));

afterEach(() => {
  clearQoderCatalog();
  vi.resetAllMocks();
});

describe("Qoder model catalog", () => {
  it("keeps disabled models and their current upstream names", async () => {
    const latest = {
      key: "qmodel_latest",
      display_name: "Qwen4-Max-Preview",
      enable: false,
      max_input_tokens: 200000,
    };
    proxyAwareFetch.mockResolvedValue(new Response(JSON.stringify({
      chat: [latest, { key: "qfmodel", display_name: "Qwen3.8-Flash", enable: true }],
    }), { status: 200 }));

    const catalog = await resolveQoderModels({
      provider: "qoder",
      accessToken: "test-token",
      providerSpecificData: { userId: "test-user" },
    }, { forceRefresh: true });

    expect(catalog.models.map(({ id, name }) => ({ id, name }))).toEqual([
      { id: "qmodel_latest", name: "Qwen4-Max-Preview" },
      { id: "qfmodel", name: "Qwen3.8-Flash" },
    ]);
    expect(catalog.rawConfigs.get("qmodel_latest")).toEqual(latest);
  });

  it.each([
    ["an empty catalog without a warning", { chat: [] }, 200, undefined],
    ["a warning when Qoder refuses", {}, 500, "Failed to fetch Qoder models."],
  ])("gives the dashboard %s", async (_answer, body, status, warning) => {
    proxyAwareFetch.mockResolvedValue(Response.json(body, { status }));
    const response = await getDashboardModels(new Request("http://localhost"), {
      params: Promise.resolve({ id: "account-1" }),
    });
    const answer = await response.json();
    expect(answer.models).toEqual([]);
    expect(answer.warning).toBe(warning);
  });
});
