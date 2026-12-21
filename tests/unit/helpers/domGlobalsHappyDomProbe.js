import { describe, expect, it, vi } from "vite-plus/test";

describe("Happy-DOM worker globals after UI tests finish", () => {
  it("leaves no manual stubs or IS_REACT_ACT_ENVIRONMENT on globalThis", () => {
    expect(
      "IS_REACT_ACT_ENVIRONMENT" in globalThis,
      "globalThis.IS_REACT_ACT_ENVIRONMENT leaked",
    ).toBe(false);
    expect(globalThis.fetch).toBeTypeOf("function");
    expect(vi.isMockFunction(globalThis.fetch)).toBe(false);
    expect(globalThis.EventSource, "globalThis.EventSource leaked").toBeUndefined();
  });
});
