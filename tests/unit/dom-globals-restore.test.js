import { describe, expect, it, vi } from "vite-plus/test";
import { mountHappyDom } from "./helpers/happyDom.js";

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

const NODE_TARGET_FILES = ["tests/unit/buttons.test.js"];
const NODE_PROBE_FILE = "tests/unit/helpers/domGlobalsNodeProbe.js";

const HAPPY_DOM_TARGET_FILES = [
  "tests/unit/model-picker.test.js",
  "tests/unit/customer-view-ui.test.js",
  "tests/unit/live-update-motion.test.js",
  "tests/unit/edit-connection-routing.test.js",
];
const HAPPY_DOM_PROBE_FILE = "tests/unit/helpers/domGlobalsHappyDomProbe.js";

const NESTED_VITEST_TIMEOUT_MS = 30_000;

async function runFilesBeforeProbe(targetFiles, probeFile, environment) {
  const { BaseSequencer, startVitest } = await import("vite-plus/test/node");
  const orderedFiles = [...targetFiles, probeFile];

  class FixedOrderSequencer extends BaseSequencer {
    async sort(files) {
      return [...files].sort(
        (a, b) =>
          orderedFiles.findIndex((file) => a.moduleId.endsWith(file)) -
          orderedFiles.findIndex((file) => b.moduleId.endsWith(file)),
      );
    }
  }

  let vitest;
  try {
    vitest = await startVitest("test", orderedFiles, {
      watch: false,
      isolate: false,
      maxWorkers: 1,
      fileParallelism: false,
      environment,
      include: orderedFiles.map((file) => file.replace(/^tests\//, "")),
      reporters: [],
      sequence: { sequencer: FixedOrderSequencer },
    });
    const modules = vitest.state.getTestModules();
    expect(modules.map((m) => m.relativeModuleId)).toEqual(orderedFiles);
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
  it(
    "restores Node globals after buttons.test.js finishes in the same worker",
    async () => {
      await runFilesBeforeProbe(NODE_TARGET_FILES, NODE_PROBE_FILE, "node");
    },
    NESTED_VITEST_TIMEOUT_MS,
  );

  it(
    "restores manual globals and stubs after the four happy-dom unit test files finish in the same worker",
    async () => {
      await runFilesBeforeProbe(HAPPY_DOM_TARGET_FILES, HAPPY_DOM_PROBE_FILE, "happy-dom");
    },
    NESTED_VITEST_TIMEOUT_MS,
  );
});
