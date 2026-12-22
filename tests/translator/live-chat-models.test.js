import { describe, expect, it } from "vite-plus/test";
import REGISTRY from "../../open-sse/providers/registry/index.js";
import { chatModels } from "./real/chatModels.js";

describe("models the live translator tests send chat prompts to", () => {
  it("are never marked as another kind, for any provider in the registry", () => {
    const markedAsAnotherKind = REGISTRY.flatMap(({ id }) =>
      chatModels(id)
        .filter(({ kind = "llm", type = "llm" }) => kind !== "llm" || type !== "llm")
        .map((model) => `${id}/${model.id}`),
    );
    expect(markedAsAnotherKind).toEqual([]);
  });

  it("include those of a provider that lists models of another kind first", () => {
    expect(chatModels("cloudflare-ai")).not.toEqual([]);
  });
});
