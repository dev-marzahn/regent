import * as fc from "fast-check";
import { describe, expect, it } from "vite-plus/test";
import {
  ANTIGRAVITY_IDE_USER_AGENT,
  ANTIGRAVITY_IDE_VERSION,
} from "../../open-sse/providers/shared.js";
import antigravity from "../../open-sse/providers/registry/antigravity.js";
import { AntigravityExecutor } from "../../open-sse/executors/antigravity.js";
import mitm from "../../src/mitm/antigravityIdeVersion.js";

const EXPECTED_VERSION = "2.33.0";

describe("Antigravity UA parity", () => {
  it("rewrites version while preserving hub/ and platform suffix, and leaves non-Antigravity UAs untouched", async () => {
    const verArb = fc
      .tuple(fc.integer({ min: 0, max: 99 }), fc.integer({ min: 0, max: 99 }), fc.integer({ min: 0, max: 99 }))
      .map(([a, b, c]) => `${a}.${b}.${c}`);
    await fc.assert(
      fc.property(
        verArb,
        verArb,
        fc.constantFrom("", "hub/"),
        fc.constantFrom("", " darwin/arm64", " linux/x64"),
        (oldVer, newVer, hub, suffix) => {
          expect(mitm.rewriteAntigravityUserAgent(`antigravity/${hub}${oldVer}${suffix}`, newVer)).toBe(
            `antigravity/${hub}${newVer}${suffix}`,
          );
        },
      ),
    );
    await fc.assert(
      fc.property(
        fc.string().filter((s) => !/antigravity\//i.test(s)),
        verArb,
        (ua, newVer) => {
          expect(mitm.rewriteAntigravityUserAgent(ua, newVer)).toBe(ua);
        },
      ),
    );
  });

  it("builds the Hub UA as antigravity/hub/<version> darwin/arm64", () => {
    expect(mitm.buildAntigravityUserAgent("9.9.9")).toBe("antigravity/hub/9.9.9 darwin/arm64");
  });

  it("keeps the version and the executor UA on one source", () => {
    expect(ANTIGRAVITY_IDE_VERSION).toBe(mitm.ANTIGRAVITY_IDE_VERSION);
    expect(ANTIGRAVITY_IDE_VERSION).toBe(EXPECTED_VERSION);
    expect(ANTIGRAVITY_IDE_USER_AGENT).toBe(`antigravity/hub/${EXPECTED_VERSION} darwin/arm64`);
  });

  it("executor and registry both emit the single-source UA", () => {
    const executor = new AntigravityExecutor();
    const headers = executor.buildHeaders({ accessToken: "tok" }, true);

    expect(antigravity.transport.headers["User-Agent"]).toBe(ANTIGRAVITY_IDE_USER_AGENT);
    expect(antigravity.oauth.loadCodeAssistUserAgent).toBe(ANTIGRAVITY_IDE_USER_AGENT);
    expect(headers["User-Agent"]).toBe(ANTIGRAVITY_IDE_USER_AGENT);
  });

  it("streaming calls send Accept: text/event-stream", () => {
    const executor = new AntigravityExecutor();
    expect(executor.buildHeaders({ accessToken: "tok" }, true)["Accept"]).toBe("text/event-stream");
  });

  it("non-streaming calls send no Accept header", () => {
    const executor = new AntigravityExecutor();
    expect(executor.buildHeaders({ accessToken: "tok" }, false)).not.toHaveProperty("Accept");
  });
});
