import { describe, expect, it } from "vite-plus/test";
import "./registerAll.js";
import {
  PROVIDER_MODELS,
  PROVIDER_ID_TO_ALIAS,
  getModelTargetFormat,
  getModelStrip,
  getModelUpstreamId,
} from "../../open-sse/config/providerModels.js";
import { PROVIDERS } from "../../open-sse/config/providers.js";
import { translateRequest } from "../../open-sse/translator/index.js";
import { FORMATS } from "../../open-sse/translator/formats.js";

const ALIAS_TO_PROVIDER_ID = Object.fromEntries(
  Object.entries(PROVIDER_ID_TO_ALIAS).map(([id, alias]) => [alias, id]),
);

function resolveTargetFormat(alias, modelId) {
  const providerId = ALIAS_TO_PROVIDER_ID[alias] || alias;
  return getModelTargetFormat(alias, modelId) || PROVIDERS[providerId]?.format || FORMATS.OPENAI;
}

function baseBody(modelId) {
  return {
    model: modelId,
    stream: true,
    max_tokens: 64,
    messages: [
      { role: "system", content: "You are a helper." },
      {
        role: "user",
        content: [
          { type: "text", text: "Hello" },
          { type: "image_url", image_url: { url: "data:image/png;base64,AAAA" } },
        ],
      },
    ],
    tools: [
      {
        type: "function",
        function: {
          name: "get_time",
          description: "x",
          parameters: { type: "object", properties: {} },
        },
      },
    ],
  };
}

describe("provider model matrix translation", () => {
  it("translates every configured LLM model from OpenAI to its target format without throwing", () => {
    let checked = 0;
    for (const [alias, models] of Object.entries(PROVIDER_MODELS)) {
      if (!Array.isArray(models) || models.length === 0) continue;
      const llm = models.filter((m) => (m.type || "llm") === "llm");
      for (const m of llm.length ? llm : models) {
        const target = resolveTargetFormat(alias, m.id);
        const upstreamId = getModelUpstreamId(alias, m.id);
        expect(typeof upstreamId === "string" && upstreamId.length > 0, `${alias}/${m.id}`).toBe(
          true,
        );
        const out = translateRequest(
          FORMATS.OPENAI,
          target,
          m.id,
          baseBody(m.id),
          true,
          null,
          alias,
        );
        expect(out, `${alias}/${m.id} -> ${target}`).toBeTruthy();
        checked += 1;
      }
    }
    expect(checked).toBeGreaterThan(0);
  });

  it("drops image payloads for every model configured with strip=[image]", () => {
    for (const [alias, models] of Object.entries(PROVIDER_MODELS)) {
      if (!Array.isArray(models)) continue;
      for (const m of models) {
        const strip = getModelStrip(alias, m.id);
        if (!strip.includes("image")) continue;
        const target = resolveTargetFormat(alias, m.id);
        const upstreamId = getModelUpstreamId(alias, m.id);
        expect(typeof upstreamId === "string" && upstreamId.length > 0, `${alias}/${m.id}`).toBe(
          true,
        );
        const out = translateRequest(
          FORMATS.OPENAI,
          target,
          m.id,
          baseBody(m.id),
          true,
          null,
          alias,
          null,
          strip,
        );
        expect(JSON.stringify(out), `${alias}/${m.id}`).not.toContain("data:image/png");
      }
    }
  });
});
