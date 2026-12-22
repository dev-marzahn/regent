import { afterAll, expect } from "vite-plus/test";

export const ABSENT_DOM_GLOBALS = [
  "window",
  "self",
  "document",
  "HTMLElement",
  "Element",
  "Node",
  "MouseEvent",
  "KeyboardEvent",
  "ResizeObserver",
  "matchMedia",
  "getComputedStyle",
  "EventSource",
  "IS_REACT_ACT_ENVIRONMENT",
];

export const NODE_PROBE_CONFIG = {
  baselineKey: Symbol.for("regent.test.nodeGlobalsBaseline"),
  trackedKeys: ["navigator", "fetch", "WebSocket", "Event"],
  absentKeys: ABSENT_DOM_GLOBALS,
};

export const HAPPY_DOM_PROBE_CONFIG = {
  baselineKey: Symbol.for("regent.test.happyDomGlobalsBaseline"),
  trackedKeys: ["EventSource", "fetch", "WebSocket", "matchMedia"],
  absentKeys: ["IS_REACT_ACT_ENVIRONMENT"],
};

export function captureGlobalsBaseline({ trackedKeys, absentKeys }) {
  const keys = [...new Set([...trackedKeys, ...absentKeys])];
  return {
    trackedKeys,
    absentKeys,
    entries: new Map(
      keys.map((key) => [
        key,
        {
          present: key in globalThis,
          descriptor: Object.getOwnPropertyDescriptor(globalThis, key),
          value: globalThis[key],
        },
      ]),
    ),
    allowedPatchedFetch: null,
  };
}

async function assertFetchRestored(baseline, fileLabel) {
  const expected = baseline.entries.get("fetch");
  const currentValue = globalThis.fetch;
  const currentDescriptor = Object.getOwnPropertyDescriptor(globalThis, "fetch");

  if (Object.is(currentValue, expected.value)) {
    expect(currentDescriptor, `${fileLabel}: globalThis.fetch descriptor changed`).toEqual(
      expected.descriptor,
    );
    return;
  }
  if (baseline.allowedPatchedFetch && Object.is(currentValue, baseline.allowedPatchedFetch)) {
    return;
  }
  const { default: patchedFetch } = await import("../../../open-sse/utils/proxyFetch.js");
  if (Object.is(currentValue, patchedFetch)) {
    baseline.allowedPatchedFetch = patchedFetch;
    return;
  }
  expect.fail(`${fileLabel}: globalThis.fetch leaked`);
}

export async function assertGlobalsRestored(baseline, fileLabel) {
  for (const key of baseline.absentKeys) {
    const expected = baseline.entries.get(key);
    expect(key in globalThis, `${fileLabel}: globalThis.${key} leaked`).toBe(false);
    expect(
      Object.getOwnPropertyDescriptor(globalThis, key),
      `${fileLabel}: globalThis.${key} descriptor changed`,
    ).toEqual(expected.descriptor);
  }

  for (const key of baseline.trackedKeys) {
    if (key === "fetch") {
      await assertFetchRestored(baseline, fileLabel);
      continue;
    }
    const expected = baseline.entries.get(key);
    expect(key in globalThis, `${fileLabel}: globalThis.${key} presence changed`).toBe(
      expected.present,
    );
    expect(
      Object.is(globalThis[key], expected.value),
      `${fileLabel}: globalThis.${key} leaked`,
    ).toBe(true);
    expect(
      Object.getOwnPropertyDescriptor(globalThis, key),
      `${fileLabel}: globalThis.${key} descriptor changed`,
    ).toEqual(expected.descriptor);
  }

  if (baseline.trackedKeys.includes("navigator")) {
    expect("clipboard" in globalThis.navigator, `${fileLabel}: navigator.clipboard leaked`).toBe(
      false,
    );
  }
}

export function registerGlobalsProbe(config) {
  globalThis[config.baselineKey] ??= captureGlobalsBaseline(config);
  afterAll(async () => {
    const baseline = globalThis[config.baselineKey];
    const fileLabel = expect.getState().testPath ?? "unknown test file";
    await assertGlobalsRestored(baseline, fileLabel);
  });
}
