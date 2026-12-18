import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import { createRequire } from "node:module";
import { getModelUpstreamId } from "../../open-sse/config/providerModels.js";
import { AntigravityExecutor } from "../../open-sse/executors/antigravity.js";
import { getPricingForModel } from "../../open-sse/providers/pricing.js";
import { getProjectIdForConnection, removeConnection } from "../../open-sse/services/projectId.js";
import { applyThinking } from "../../open-sse/translator/concerns/thinkingUnified.js";
import {
  getAntigravityModelFamily,
  getAntigravityModelQuota,
} from "../../src/sse/services/antigravityQuota.js";

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const require = createRequire(import.meta.url);
const mitmConfig = require("../../src/mitm/config.js");

function transformAntigravityTier(modelId, requestBody = {}) {
  const upstreamModel = getModelUpstreamId("ag", modelId, requestBody);
  const wireModel = upstreamModel.replace(/\([^)]*\)$/, "");
  const body = {
    model: wireModel,
    request: {
      contents: [{ role: "user", parts: [{ text: "hello" }] }],
      generationConfig: {},
    },
  };
  applyThinking("antigravity", upstreamModel, body, "antigravity");
  const finalBody = new AntigravityExecutor().transformRequest(wireModel, body, true, {
    projectId: "project",
    connectionId: "connection",
  });
  return { upstreamModel, finalBody };
}

describe("Antigravity tiered model pipeline (Claude 5.5, Gemini 3.x, Gemini 4)", () => {
  it.each([
    ["claude-sonnet-5-5", {}, "claude-sonnet-5-5-medium", "medium"],
    ["claude-sonnet-5-5-low", {}, "claude-sonnet-5-5-low", "low"],
    ["claude-sonnet-5-5-medium", {}, "claude-sonnet-5-5-medium", "medium"],
    ["claude-sonnet-5-5-high", {}, "claude-sonnet-5-5-high", "high"],
    ["claude-sonnet-5-5-max", {}, "claude-sonnet-5-5-max", "max"],
    ["claude-sonnet-5-5", { output_config: { effort: "max" } }, "claude-sonnet-5-5-max", "max"],
    ["claude-opus-5-5", {}, "claude-opus-5-5-medium", "medium"],
    ["claude-opus-5-5-max", {}, "claude-opus-5-5-max", "max"],
    ["gemini-3.6-flash-high", {}, "gemini-3.6-flash-tiered", "high"],
    ["gemini-3.6-flash-medium", {}, "gemini-3.6-flash-tiered", "medium"],
    ["gemini-3.6-flash-low", {}, "gemini-3.6-flash-tiered", "low"],
    ["gemini-3.7-flash-high", {}, "gemini-3.7-flash-tiered", "high"],
    ["gemini-3.7-flash-medium", {}, "gemini-3.7-flash-tiered", "medium"],
    ["gemini-3.7-flash-low", {}, "gemini-3.7-flash-tiered", "low"],
    ["gemini-3.8-flash-high", {}, "gemini-3.8-flash-high", "high"],
    ["gemini-3.8-flash-medium", {}, "gemini-3.8-flash-medium", "medium"],
    ["gemini-3.8-flash-low", {}, "gemini-3.8-flash-low", "low"],
    ["gemini-4-argon-high", {}, "gemini-4-argon-high", "high"],
    ["gemini-4-argon-medium", {}, "gemini-4-argon-medium", "medium"],
    ["gemini-4-argon-low", {}, "gemini-4-argon-low", "low"],
    ["gemini-4-hydrogen-xhigh", {}, "gemini-4-hydrogen-xhigh", "xhigh"],
    ["gemini-4-hydrogen-high", {}, "gemini-4-hydrogen-high", "high"],
    ["gemini-4-hydrogen-medium", {}, "gemini-4-hydrogen-medium", "medium"],
    ["gemini-4-hydrogen-low", {}, "gemini-4-hydrogen-low", "low"],
    ["gemini-4-neon", { reasoning_effort: "xhigh" }, "gemini-4-neon-xhigh", "xhigh"],
    ["gemini-4-neon", { reasoning_effort: "max" }, "gemini-4-neon-xhigh", "xhigh"],
    ["gemini-4-hydrogen", { reasoning_effort: "xhigh" }, "gemini-4-hydrogen-xhigh", "xhigh"],
    ["gemini-4-hydrogen", { reasoning_effort: "max" }, "gemini-4-hydrogen-xhigh", "xhigh"],
    ["gemini-4-carbon", { reasoning_effort: "xhigh" }, "gemini-4-carbon-high", "high"],
    ["gemini-4-argon", { reasoning_effort: "max" }, "gemini-4-argon-high", "high"],
  ])(
    "%s resolves to wire model %s with thinkingLevel %s",
    (modelId, requestBody, expectedWireModel, expectedLevel) => {
      const { upstreamModel, finalBody } = transformAntigravityTier(modelId, requestBody);
      expect(upstreamModel).toBe(`${expectedWireModel}(${expectedLevel})`);
      expect(finalBody.model).toBe(expectedWireModel);
      expect(finalBody.request.generationConfig.thinkingConfig).toEqual({
        thinkingLevel: expectedLevel,
        includeThoughts: true,
      });
      expect(finalBody.thinking).toBeUndefined();
      expect(finalBody.output_config).toBeUndefined();
    },
  );

  it.each([
    ["gemini-3.8-flash", { reasoning_effort: "high" }, "gemini-3.8-flash-high(high)"],
    ["gemini-3.8-flash", { reasoning_effort: "low" }, "gemini-3.8-flash-low(low)"],
    ["gemini-3.8-flash", { reasoning_effort: "medium" }, "gemini-3.8-flash-medium(medium)"],
    ["gemini-3.8-flash", {}, "gemini-3.8-flash-medium(medium)"],
    ["gemini-3.8-flash", { thinking: { budget_tokens: 24576 } }, "gemini-3.8-flash-high(high)"],
    ["gemini-3.8-flash", { thinking: { budget_tokens: 2048 } }, "gemini-3.8-flash-low(low)"],
    ["gemini-3.8-flash", { thinking: { budget_tokens: 8192 } }, "gemini-3.8-flash-medium(medium)"],
    ["gemini-3.8-flash", { output_config: { effort: "high" } }, "gemini-3.8-flash-high(high)"],
    ["gemini-3.8-flash(low)", { reasoning_effort: "high" }, "gemini-3.8-flash-low(low)"],
    ["gemini-4-hydrogen", {}, "gemini-4-hydrogen-high(high)"],
    ["gemini-4-hydrogen", { reasoning_effort: "low" }, "gemini-4-hydrogen-low(low)"],
  ])("adapts %s from client effort/budget to %s", (modelId, body, expectedUpstream) => {
    expect(getModelUpstreamId("ag", modelId, body)).toBe(expectedUpstream);
  });
});

describe("Gemini 4 thinking clamps", () => {
  it.each([
    [
      "gemini",
      "gemini-4-argon",
      "vertex",
      { reasoning_effort: "none" },
      { thinkingLevel: "low", includeThoughts: true },
    ],
    [
      "gemini",
      "gemini-4-argon",
      "vertex",
      { thinking: { type: "enabled", budget_tokens: 512 } },
      { thinkingLevel: "low", includeThoughts: true },
    ],
    [
      "gemini",
      "gemini-4-argon",
      "vertex",
      { reasoning_effort: "high" },
      { thinkingLevel: "high", includeThoughts: true },
    ],
    [
      "gemini",
      "gemini-3.8-flash",
      "gemini",
      { reasoning_effort: "none" },
      { thinkingLevel: "minimal", includeThoughts: false },
    ],
  ])(
    "applyThinking(%s, %s) produces expected thinkingConfig",
    (provider, model, targetFormat, input, expected) => {
      const body = structuredClone(input);
      applyThinking(provider, model, body, targetFormat);
      expect(body.generationConfig.thinkingConfig).toEqual(expected);
    },
  );

  it.each([
    ["gemini-4-neon", "none", "low"],
    ["gemini-4-hydrogen", "none", "low"],
    ["gemini-4-carbon", "xhigh", "high"],
  ])("clamps %s reasoning_effort=%s to %s on Antigravity", (model, effort, expectedLevel) => {
    const body = { reasoning_effort: effort, request: { contents: [], generationConfig: {} } };
    applyThinking("antigravity", model, body, "antigravity");
    expect(body.request.generationConfig.thinkingConfig).toEqual({
      thinkingLevel: expectedLevel,
      includeThoughts: true,
    });
  });
});

describe("Gemini 3.x MITM tier extraction", () => {
  it.each([
    ["3.6", "high", "gemini-3.6-flash-high"],
    ["3.6", "medium", "gemini-3.6-flash-medium"],
    ["3.6", "low", "gemini-3.6-flash-low"],
    ["3.6", "unknown", "gemini-3.6-flash-medium"],
    ["3.7", "high", "gemini-3.7-flash-high"],
    ["3.7", "medium", "gemini-3.7-flash-medium"],
    ["3.7", "low", "gemini-3.7-flash-low"],
    ["3.7", "unknown", "gemini-3.7-flash-medium"],
    ["3.8", "high", "gemini-3.8-flash-high"],
    ["3.8", "medium", "gemini-3.8-flash-medium"],
    ["3.8", "low", "gemini-3.8-flash-low"],
    ["3.8", "unknown", "gemini-3.8-flash-medium"],
  ])("extracts Gemini %s tier %s as %s", (version, tier, expected) => {
    const body = Buffer.from(
      JSON.stringify({
        request: { generationConfig: { thinkingConfig: { thinkingLevel: tier } } },
      }),
    );
    expect(
      mitmConfig.extractModel(
        `/v1internal/models/gemini-${version}-flash-tiered:streamGenerateContent`,
        body,
      ),
    ).toBe(expected);
  });
});

describe("Gemini 4 Hydrogen Antigravity quota resolution", () => {
  it("maps gemini-4-hydrogen to the shared gemini quota family and resolves high alias", () => {
    expect(getAntigravityModelFamily("gemini-4-hydrogen")).toBe("gemini");
    expect(getAntigravityModelFamily("gemini-4-hydrogen-xhigh")).toBe("gemini");

    const quotas = {
      "gemini-4-hydrogen-high": { remainingPercentage: 80, resetAt: "2026-11-15T00:00:00Z" },
      gemini_session: { remainingPercentage: 90, resetAt: "2026-11-14T12:00:00Z" },
    };
    expect(getAntigravityModelQuota(quotas, "gemini-4-hydrogen")).toEqual({
      remainingPercentage: 80,
      resetAt: "2026-11-15T00:00:00Z",
    });
  });
});

describe("Cloud Code project discovery and tiered pricing pattern resolution", () => {
  it.each([
    ["gemini-cli", "gemini-project"],
    ["antigravity", "antigravity-project"],
  ])(
    "discovers projectId via prod cloudcode endpoint for %s",
    async (provider, expectedProject) => {
      const connectionId = `${provider}-discovery-test`;
      const fetchMock = vi.fn(async () => ({
        ok: true,
        json: async () => ({ cloudaicompanionProject: { id: expectedProject } }),
      }));
      vi.stubGlobal("fetch", fetchMock);
      try {
        const projectId = await getProjectIdForConnection(connectionId, "token", provider);
        expect(projectId).toBe(expectedProject);
        expect(fetchMock.mock.calls[0][0]).toBe(
          "https://cloudcode-pa.googleapis.com/v1internal:loadCodeAssist",
        );
      } finally {
        removeConnection(connectionId);
      }
    },
  );

  it.each([
    ["claude", "claude-opus-5-5-max", "claude-opus-5-5"],
    ["antigravity", "gemini-4-hydrogen-xhigh", "gemini-4-hydrogen"],
  ])(
    "resolves tiered suffix %s/%s to the base model's pricing",
    (provider, tieredModel, baseModel) => {
      const tiered = getPricingForModel(provider, tieredModel);
      expect(tiered).toBeTruthy();
      expect(tiered).toEqual(getPricingForModel(provider, baseModel));
    },
  );
});
