import { describe, expect, it, vi } from "vite-plus/test";
import {
  ABSENT_DOM_GLOBALS,
  NODE_PROBE_CONFIG,
  assertGlobalsRestored,
  captureGlobalsBaseline,
} from "./helpers/domGlobalsProbe.js";
import { mountHappyDom } from "./helpers/happyDom.js";

const NODE_TARGET_GROUPS = {
  sharedNodeWorker: [
    "tests/unit/buttons.test.js",
    "tests/unit/headroom-detect.test.js",
    "tests/unit/headroom-responses-format.test.js",
    "tests/unit/headroom-chat-core.test.js",
    "tests/unit/gemini-native-endpoint-behaviour.test.js",
    "tests/unit/fish-audio-tts.test.js",
    "tests/unit/stt-multipart-undici.test.js",
  ],
  isolatedProxyFetchMock: ["tests/unit/xai-oauth-service.test.js"],
  isolatedChatCoreMocks: ["tests/unit/rtk-cursor-pretranslate.test.js"],
  isolatedAuthAndLocalDbMocks: ["tests/unit/gemini-live-stt-local-errors.test.js"],
};
const NODE_PROBE_FILE = "tests/unit/helpers/domGlobalsNodeProbe.js";

const HAPPY_DOM_TARGET_FILES = [
  "tests/unit/model-picker.test.js",
  "tests/unit/customer-view-ui.test.js",
  "tests/unit/live-update-motion.test.js",
  "tests/unit/edit-connection-routing.test.js",
  "tests/unit/a11y-controls.test.js",
  "tests/unit/activation-guard.test.js",
  "tests/unit/choice-controls.test.js",
  "tests/unit/dialog-initial-focus.test.js",
  "tests/unit/key-pricing-ui.test.js",
  "tests/unit/opendesign-control-key-modal.test.js",
  "tests/unit/settings-backup-ui.test.js",
  "tests/unit/usage-live-filters.test.js",
];
const HAPPY_DOM_PROBE_FILE = "tests/unit/helpers/domGlobalsHappyDomProbe.js";

const NESTED_VITEST_OPTIONS = { tags: ["kind/slow", "feature/ui"], timeout: 120_000 };

async function runFilesWithProbe(targetFiles, probeSetupFile, environment) {
  const { BaseSequencer, startVitest } = await import("vite-plus/test/node");

  class FixedOrderSequencer extends BaseSequencer {
    async sort(files) {
      return [...files].sort(
        (a, b) =>
          targetFiles.findIndex((file) => a.moduleId.endsWith(file)) -
          targetFiles.findIndex((file) => b.moduleId.endsWith(file)),
      );
    }
  }

  let vitest;
  try {
    vitest = await startVitest("test", targetFiles, {
      watch: false,
      isolate: false,
      maxWorkers: 1,
      fileParallelism: false,
      environment,
      setupFiles: [probeSetupFile],
      include: targetFiles.map((file) => file.replace(/^tests\//, "")),
      reporters: [],
      sequence: { sequencer: FixedOrderSequencer },
    });
    const modules = vitest.state.getTestModules();
    expect(modules.map((m) => m.relativeModuleId)).toEqual(targetFiles);
    for (const mod of modules) {
      expect(mod.errors(), `${mod.relativeModuleId} had module errors`).toEqual([]);
      const tests = [...mod.children.allTests()];
      expect(
        tests.filter((t) => t.result().state === "passed").length,
        `${mod.relativeModuleId} ran no passing tests`,
      ).toBeGreaterThan(0);
    }
    const failures = modules.flatMap((m) =>
      [...m.children.allTests()]
        .filter((t) => t.result().state === "failed")
        .map(
          (t) =>
            `${m.relativeModuleId} > ${t.fullName}: ${t
              .result()
              .errors?.map((e) => e.message)
              .join("; ")}`,
        ),
    );
    expect(failures).toEqual([]);
    expect(vitest.state.getUnhandledErrors()).toEqual([]);
  } finally {
    await vitest?.close();
  }
}

describe("mountHappyDom", () => {
  it("installs DOM globals and restores Node descriptors on cleanup", async () => {
    const before = new Map(
      [...ABSENT_DOM_GLOBALS, "navigator", "Event", "fetch"].map((key) => [
        key,
        Object.getOwnPropertyDescriptor(globalThis, key),
      ]),
    );

    const dom = mountHappyDom({ url: "http://localhost:20137/" });
    try {
      expect(globalThis.window).toBe(dom.win);
      expect(globalThis.document).toBe(dom.win.document);
      expect(globalThis.navigator).toBe(dom.win.navigator);
      expect(globalThis.IS_REACT_ACT_ENVIRONMENT).toBe(true);
      expect(globalThis.matchMedia).toBeTypeOf("function");
      expect(globalThis.getComputedStyle).toBeTypeOf("function");

      globalThis.matchMedia = vi.fn();
      globalThis.getComputedStyle = vi.fn();
      Object.defineProperty(globalThis.navigator, "clipboard", {
        configurable: true,
        value: { writeText: vi.fn() },
      });
    } finally {
      await dom.cleanup();
    }

    for (const [key, expected] of before) {
      expect(Object.getOwnPropertyDescriptor(globalThis, key), `globalThis.${key}`).toEqual(
        expected,
      );
    }
    for (const key of ABSENT_DOM_GLOBALS) {
      expect(key in globalThis, `globalThis.${key} leaked`).toBe(false);
    }
    expect("clipboard" in globalThis.navigator).toBe(false);
  });
});

describe("DOM global isolation across unit test files", () => {
  it("rejects plain-function fetch stubs and WebSocket stubs against the captured baseline", async () => {
    const baseline = captureGlobalsBaseline(NODE_PROBE_CONFIG);

    vi.stubGlobal("fetch", async function fetch() {
      return new Response("stub");
    });
    try {
      await expect(assertGlobalsRestored(baseline, "plain-fetch.test.js")).rejects.toThrow(
        "plain-fetch.test.js: globalThis.fetch leaked",
      );
    } finally {
      vi.unstubAllGlobals();
    }

    vi.stubGlobal(
      "WebSocket",
      class WebSocket {
        static OPEN = 1;
      },
    );
    try {
      await expect(assertGlobalsRestored(baseline, "ws-stub.test.js")).rejects.toThrow(
        "ws-stub.test.js: globalThis.WebSocket leaked",
      );
    } finally {
      vi.unstubAllGlobals();
    }

    await expect(assertGlobalsRestored(baseline, "clean.test.js")).resolves.toBeUndefined();
  });

  it("rejects a plain-function fetch stub in the happy-dom probe before proxyFetch is imported", async () => {
    vi.resetModules();
    const {
      HAPPY_DOM_PROBE_CONFIG,
      assertGlobalsRestored: assertFreshGlobalsRestored,
      captureGlobalsBaseline: captureFreshGlobalsBaseline,
    } = await import("./helpers/domGlobalsProbe.js");
    const baseline = captureFreshGlobalsBaseline(HAPPY_DOM_PROBE_CONFIG);

    vi.stubGlobal("fetch", async function fetch() {
      return new Response("stub");
    });
    try {
      await expect(
        assertFreshGlobalsRestored(baseline, "happy-dom-plain-fetch.test.js"),
      ).rejects.toThrow("happy-dom-plain-fetch.test.js: globalThis.fetch leaked");
    } finally {
      vi.unstubAllGlobals();
    }

    await expect(
      assertFreshGlobalsRestored(baseline, "happy-dom-clean.test.js"),
    ).resolves.toBeUndefined();
  });

  it(
    "restores Node globals after each Node unit test file finishes in the same worker",
    NESTED_VITEST_OPTIONS,
    async () => {
      for (const group of Object.values(NODE_TARGET_GROUPS)) {
        await runFilesWithProbe(group, NODE_PROBE_FILE, "node");
      }
    },
  );

  it(
    "restores manual globals and stubs after each happy-dom unit test file finishes in the same worker",
    NESTED_VITEST_OPTIONS,
    async () => {
      await runFilesWithProbe(HAPPY_DOM_TARGET_FILES, HAPPY_DOM_PROBE_FILE, "happy-dom");
    },
  );
});
