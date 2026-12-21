import { describe, expect, it, vi } from "vite-plus/test";

const db = vi.hoisted(() => ({
  getProviderConnections: vi.fn(),
  getCombos: vi.fn(async () => []),
  getCustomModels: vi.fn(async () => []),
  getModelAliases: vi.fn(async () => ({})),
}));

vi.mock("open-sse/services/opencodeModels.js");
vi.mock("@/lib/localDb", () => db);
vi.mock("@/lib/disabledModelsDb", () => ({
  getDisabledModels: vi.fn(async () => ({})),
}));

const { buildModelsList } = await import("../../src/app/api/v1/models/modelsList.js");

async function listFor(providerId, modelId) {
  db.getProviderConnections.mockResolvedValue([
    {
      id: 1,
      provider: providerId,
      isActive: true,
      providerSpecificData: { enabledModels: [modelId] },
    },
  ]);
  const models = await buildModelsList(["llm"]);
  return models.find((m) => m.id.endsWith(`/${modelId}`));
}

describe("/v1/models thinking_levels", () => {
  it("publishes thinking_levels for reasoning models", async () => {
    const entry = await listFor("claude", "claude-haiku-5-5");
    expect(entry).toBeDefined();
    expect(entry.thinking_levels).toEqual(["none", "low", "medium", "high", "xhigh", "max"]);
  });

  it("omits thinking_levels for models without reasoning", async () => {
    const entry = await listFor("openai", "gpt-4o");
    expect(entry).toBeDefined();
    expect(entry).not.toHaveProperty("thinking_levels");
  });
});
