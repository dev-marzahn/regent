import { describe, expect, it, vi } from "vite-plus/test";

const ABSENT_DOM_GLOBALS = [
  "window",
  "self",
  "document",
  "HTMLElement",
  "Element",
  "Node",
  "MouseEvent",
  "KeyboardEvent",
  "matchMedia",
  "getComputedStyle",
  "EventSource",
  "IS_REACT_ACT_ENVIRONMENT",
];

describe("Node globals after manual happy-dom tests finish", () => {
  it("leaves globalThis at Node defaults", () => {
    for (const key of ABSENT_DOM_GLOBALS) {
      expect(key in globalThis, `globalThis.${key} leaked`).toBe(false);
    }

    const navDesc = Object.getOwnPropertyDescriptor(globalThis, "navigator");
    expect(typeof navDesc?.get, "globalThis.navigator should remain Node's native getter").toBe(
      "function",
    );
    expect(globalThis.navigator.userAgent).toMatch(/^Node\.js\//);
    expect("clipboard" in globalThis.navigator).toBe(false);

    expect(globalThis.fetch).toBeTypeOf("function");
    expect(vi.isMockFunction(globalThis.fetch)).toBe(false);
    expect(globalThis.Event).toBeTypeOf("function");
  });
});
