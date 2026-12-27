import { describe, expect, it } from "vite-plus/test";
import { getExecutor } from "../../open-sse/executors/index.js";
import anthropic from "../../open-sse/providers/registry/anthropic.js";
import claudeCode from "../../open-sse/providers/registry/claude.js";
import REGISTRY from "../../open-sse/providers/registry/index.js";
import { resolveTransport } from "../../open-sse/services/provider.js";
import { catalogJson, catalogOf } from "../../scripts/provider-catalog.mjs";
import { sourceOf } from "./helpers/sourceFiles.js";

const KEY = "sk-PLANTED-4f1c";
const OPTIONAL_FIELDS_REGENT_ADDS = {
  mistral: { metadata: { call_source: "vibe_code" } },
  volink: { cache_control: { type: "ephemeral" } },
};

const apiKeyProviders = catalogOf(REGISTRY).filter(({ id }) => id !== "claude");

describe("the provider catalog in the Kotlin library", () => {
  it("is up to date with the registry", () => {
    const committed = sourceOf(
      import.meta.glob("../../kotlin/providers/src/commonMain/resources/provider-catalog.json", {
        query: "?raw",
      }),
    );
    expect(
      committed,
      "provider-catalog.json is stale: run `bun run providers:catalog` and commit the result",
    ).toBe(catalogJson());
  });

  it.each(apiKeyProviders)("describes the request Regent sends to $id", (provider) => {
    const { id, format, url, headers, credential, models } = provider;
    const executor = getExecutor(id);
    const credentials = {
      apiKey: KEY,
      authType: "apikey",
      runtimeTransport: resolveTransport(id, format),
    };
    const model = models[0]?.id ?? "any-model";
    const body = { model, messages: [{ role: "user", content: "hi" }], stream: true };

    expect(executor.buildUrl(model, true, 0, credentials)).toBe(url);
    expect(executor.buildHeaders(credentials, true, url, model, body)).toEqual({
      "Content-Type": "application/json",
      Accept: "text/event-stream",
      ...headers,
      [credential.name]: `${credential.prefix}${KEY}`,
    });
    expect(executor.transformRequest(model, structuredClone(body), true, credentials)).toEqual({
      ...body,
      ...OPTIONAL_FIELDS_REGENT_ADDS[id],
    });
  });

  it("lists each model once, under the id the provider accepts", () => {
    const { models } = apiKeyProviders.find(({ id }) => id === "deepseek");
    const ids = models.map(({ id }) => id);
    expect(models).toContainEqual({ id: "deepseek-flash", name: "DeepSeek V4.1 Flash" });
    expect(ids).not.toContain("deepseek-v4.1-flash");
    expect(ids).toEqual([...new Set(ids)]);
  });

  it("uses the format all chat models take when the provider's first one is not", () => {
    expect(apiKeyProviders.find(({ id }) => id === "muse")).toMatchObject({
      format: "openai-responses",
      url: "https://api.meta.ai/v1/responses",
    });
  });

  it("leaves secrets,sign-in data and unknown registry fields out", () => {
    const planted = {
      ...claudeCode,
      newField: "PLANTED",
      display: { ...claudeCode.display, newField: "PLANTED" },
      transport: { ...claudeCode.transport, clientSecret: "PLANTED", newField: "PLANTED" },
      oauth: { ...claudeCode.oauth, clientSecret: "PLANTED" },
      models: claudeCode.models.map((model) => ({ ...model, newField: "PLANTED" })),
    };
    expect(catalogOf([planted])).toEqual(catalogOf([claudeCode]));
  });

  it.each([
    ["is hidden", { hidden: true }],
    ["is deprecated", { display: { ...anthropic.display, deprecated: true } }],
    ["needs no key", { noAuth: true }],
    ["takes no API key", { authModes: ["oauth"] }],
    ["needs more than a key", { hasProviderSpecificData: true }],
    ["speaks another format", { transport: { ...anthropic.transport, format: "gemini" } }],
    ["does not chat", { serviceKinds: ["embedding"] }],
    [
      "has no format that all its chat models take",
      {
        transports: [{ ...anthropic.transport, format: "openai" }],
        models: [
          { id: "messages-only", name: "Messages only", supportedFormats: ["claude"] },
          { id: "chat-only", name: "Chat only", supportedFormats: ["openai"] },
        ],
      },
    ],
  ])("leaves out a provider that %s", (_, change) => {
    expect(catalogOf([anthropic])).toHaveLength(1);
    expect(catalogOf([{ ...anthropic, ...change }])).toEqual([]);
  });
});
