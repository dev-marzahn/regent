import { describe, expect, it } from "vite-plus/test";
import * as fc from "fast-check";
import {
  deriveProfileNameFromModel,
  buildCodexProfileToml,
  parseCodexProfileModel,
} from "../../src/app/(dashboard)/dashboard/cli-tools/components/codexConfig.js";

const providerArb = fc.stringMatching(/^[a-z][a-z0-9]{0,9}$/).filter((value) => value !== "config");
const restArb = fc.stringMatching(/^[a-z0-9][a-z0-9.-]{0,15}$/);
const slashlessModelArb = fc
  .stringMatching(/^[a-z0-9]([a-z0-9-]{0,14}[a-z0-9])?$/)
  .filter((value) => value !== "config");
const modelArb = fc.stringMatching(/^[A-Za-z0-9][A-Za-z0-9._/-]{0,30}$/);
const nameArb = fc.stringMatching(/^[a-z][a-z0-9-]{0,15}$/);
const existingNamesArb = fc.array(fc.stringMatching(/^[a-z][a-z0-9-]{0,5}$/), { maxLength: 8 });

describe("deriveProfileNameFromModel", () => {
  it("uses the provider segment of a slashed model", async () => {
    await fc.assert(
      fc.property(providerArb, restArb, (provider, rest) => {
        expect(deriveProfileNameFromModel(`${provider}/${rest}`)).toBe(provider);
      }),
    );
  });

  it("uses the whole model when it has no slash", async () => {
    await fc.assert(
      fc.property(slashlessModelArb, (model) => {
        expect(deriveProfileNameFromModel(model)).toBe(model);
      }),
    );
  });

  it("never collides with an existing profile name", async () => {
    await fc.assert(
      fc.property(modelArb, existingNamesArb, (model, existing) => {
        const derived = deriveProfileNameFromModel(model, existing);
        expect(existing).not.toContain(derived);
        expect(derived).toMatch(/^[a-z0-9][a-z0-9_-]*$/);
      }),
    );
  });

  it("numbers successive conflicts of the same provider", () => {
    expect(deriveProfileNameFromModel("anthropic/claude-3-5-haiku", ["anthropic"])).toBe(
      "anthropic-2",
    );
    expect(
      deriveProfileNameFromModel("anthropic/claude-3-5-haiku", ["anthropic", "anthropic-2"]),
    ).toBe("anthropic-3");
  });

  it.each([
    [undefined, "model"],
    [null, "model"],
    ["", "model"],
    [42, "model"],
    ["///", "model"],
    ["-_-", "model"],
    ["config", "model-config"],
    ["  Config/x  ", "model-config"],
    ["  OpenAI/gpt  ", "openai"],
  ])("normalises %j to %s", (input, expected) => {
    expect(deriveProfileNameFromModel(input)).toBe(expected);
  });
});

describe("codex profile TOML", () => {
  it("round-trips the model through build and parse", async () => {
    await fc.assert(
      fc.property(nameArb, modelArb, (name, model) => {
        expect(parseCodexProfileModel(buildCodexProfileToml({ name, model }))).toBe(model);
      }),
    );
  });

  it.each([[undefined], [null], [42], [""], ['model_provider = "regent"\n']])(
    "parses %j as no model",
    (input) => {
      expect(parseCodexProfileModel(input)).toBe("");
    },
  );
});
