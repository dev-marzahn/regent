import * as fc from "fast-check";
import { describe, expect, it } from "vite-plus/test";
import { renameBlock } from "@regent/providers";

describe("a request block sent through the Kotlin library", () => {
  it("comes back with the exact JSON text JavaScript would write", () => {
    fc.assert(
      fc.property(fc.dictionary(fc.string({ unit: "binary" }), fc.jsonValue()), (fields) => {
        const block = { type: "tool_use", name: "before", ...fields };
        expect(JSON.stringify(renameBlock(block, "after"))).toBe(
          JSON.stringify({ ...block, name: "after" }),
        );
      }),
    );
  });

  it.each([
    ["integer-like keys", '{"b":1,"2":2,"1":3,"name":"x"}'],
    ["numbers", '{"name":"x","n":[-0,1e21,1.50,1e-7,12345678901234567890,1e400]}'],
    ["text outside ASCII and lone surrogates", '{"name":"x","text":"grüße 🦊 \\ud83d \\u2028"}'],
    ["a __proto__ field", '{"name":"x","__proto__":{"admin":true}}'],
    ["strings that look like other values", '{"name":"x","s":["true","1","null",""]}'],
  ])("keeps %s", (_, json) => {
    expect(JSON.stringify(renameBlock(JSON.parse(json), "x"))).toBe(
      JSON.stringify(JSON.parse(json)),
    );
  });

  it("leaves out undefined fields and doesn't change the block it was given", () => {
    const block = { name: "before", cache_control: undefined, input: { path: "/tmp" } };

    expect(Object.keys(renameBlock(block, "after"))).toEqual(["name", "input"]);
    expect(block.name).toBe("before");
  });
});
