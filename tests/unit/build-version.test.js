import { readFileSync } from "node:fs";
import React, { act } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import pkg from "../../package.json" with { type: "json" };
import { resolveBuildInfo } from "../../src/lib/buildVersion.js";
import { currentVersion, findUpdate } from "../../src/lib/updates/releases.js";
import { parseVersion } from "../../src/lib/updates/version.js";
import { mountHappyDom } from "./helpers/happyDom.js";

vi.mock("@/shared/components/LanguageSwitcher", () => ({
  default: () => null,
}));

vi.mock("../../src/ui/frame/useUpdate", () => ({
  useUpdate: () => ({ info: null }),
}));

const h = React.createElement;
const ORIGINAL_APP_VERSION = process.env.APP_VERSION;

function restoreAppVersion() {
  if (ORIGINAL_APP_VERSION === undefined) {
    delete process.env.APP_VERSION;
  } else {
    process.env.APP_VERSION = ORIGINAL_APP_VERSION;
  }
}

describe("resolveBuildInfo", () => {
  it("resolves canary build versions carrying build metadata", () => {
    expect(resolveBuildInfo("102.11.0+5.abc1234", "102.11.0")).toEqual({
      version: "102.11.0+5.abc1234",
      buildKind: "canary",
    });
    expect(resolveBuildInfo("v102.11.0+5.abc1234", "102.11.0")).toEqual({
      version: "102.11.0+5.abc1234",
      buildKind: "canary",
    });
  });

  it("agrees with parseVersion on build metadata", () => {
    const parsed = parseVersion("102.11.0+5.abc1234");
    expect(parsed?.build).toBe("5.abc1234");
    expect(resolveBuildInfo("102.11.0+5.abc1234", "102.11.0")).toEqual({
      version: "102.11.0+5.abc1234",
      buildKind: "canary",
    });
  });

  it("resolves stable release versions without build metadata", () => {
    expect(resolveBuildInfo("102.11.0", "102.10.0")).toEqual({
      version: "102.11.0",
      buildKind: "stable",
    });
    expect(resolveBuildInfo("102.11.0-rc.1", "102.10.0")).toEqual({
      version: "102.11.0-rc.1",
      buildKind: "stable",
    });
  });

  it("falls back to package.json version when APP_VERSION is absent or invalid", () => {
    for (const invalid of [undefined, null, "", "   ", "unknown", "not-a-version", "102.11.0+"]) {
      expect(resolveBuildInfo(invalid, "102.11.0")).toEqual({
        version: "102.11.0",
        buildKind: "stable",
      });
    }
    expect(resolveBuildInfo("unknown", "102.11.0+local.1")).toEqual({
      version: "102.11.0",
      buildKind: "stable",
    });
    expect(resolveBuildInfo("unknown", "not-a-version")).toEqual({
      version: "not-a-version",
      buildKind: "stable",
    });
  });
});

describe("build version wiring", () => {
  afterEach(() => {
    restoreAppVersion();
    vi.resetModules();
  });

  it("exposes APP_VERSION through APP_CONFIG and keeps update check on package.json", async () => {
    process.env.APP_VERSION = "102.11.0+5.abc1234";
    vi.resetModules();

    const { APP_CONFIG } = await import("../../src/shared/constants/config.js");
    expect(APP_CONFIG.version).toBe("102.11.0+5.abc1234");
    expect(APP_CONFIG.buildKind).toBe("canary");

    expect(currentVersion()).toBe(pkg.version);
    const sameStable = [{ tag: `v${pkg.version}`, url: "https://example.invalid/same" }];
    expect(findUpdate(sameStable, currentVersion())).toBeNull();

    const [major, minor] = pkg.version.split(".").map(Number);
    const nextStable = `${major}.${minor + 1}.0`;
    const releases = [
      { tag: `v${pkg.version}`, url: "https://example.invalid/same" },
      { tag: `v${nextStable}`, url: "https://example.invalid/next" },
    ];
    expect(findUpdate(releases, currentVersion())).toEqual({
      version: nextStable,
      url: "https://example.invalid/next",
    });
  });

  it("exposes APP_VERSION in next.config.mjs and passes it into the Docker builder stage", async () => {
    process.env.APP_VERSION = "102.11.0+5.abc1234";
    vi.resetModules();
    const { default: nextConfig } = await import("../../next.config.mjs");
    expect(nextConfig.env.APP_VERSION).toBe("102.11.0+5.abc1234");

    const dockerfile = readFileSync(new URL("../../Dockerfile", import.meta.url), "utf8");
    const stages = dockerfile.split(/^FROM\s+/m).slice(1);
    const builderStage = stages.find((stage) => /^[^\n]*\bAS\s+builder\b/i.test(stage));
    expect(builderStage, "Dockerfile must define a builder stage").toBeDefined();
    const argIndex = builderStage.search(/^ARG\s+APP_VERSION\b/m);
    const buildIndex = builderStage.search(/^RUN\s+bun\s+run\s+build\b/m);
    expect(argIndex, "builder stage must declare ARG APP_VERSION").toBeGreaterThan(-1);
    expect(
      buildIndex,
      "builder stage must run bun run build after ARG APP_VERSION",
    ).toBeGreaterThan(argIndex);
  });
});

describe("AccountMenu version display", () => {
  let dom;

  beforeEach(() => {
    dom = mountHappyDom();
  });

  afterEach(async () => {
    await dom.cleanup();
    restoreAppVersion();
    vi.resetModules();
  });

  async function renderOpenMenu(appVersion) {
    if (appVersion === undefined) {
      delete process.env.APP_VERSION;
    } else {
      process.env.APP_VERSION = appVersion;
    }
    vi.resetModules();
    const { AccountMenu } = await import("../../src/ui/frame/AccountMenu.tsx");

    await act(async () => {
      dom.root.render(h(AccountMenu, { auth: {}, active: false }));
    });
    const trigger = dom.container.querySelector('button[aria-label="Settings & account"]');
    await act(async () => {
      trigger.click();
    });
  }

  it("shows the full canary version and Canary mark for canary builds", async () => {
    await renderOpenMenu("102.11.0+5.abc1234");
    const text = document.body.textContent ?? "";
    expect(text).toContain("v102.11.0+5.abc1234");
    expect(text).toContain("Canary");
  });

  it("shows a stable version without the Canary mark", async () => {
    await renderOpenMenu("102.11.0");
    const text = document.body.textContent ?? "";
    expect(text).toContain("v102.11.0");
    expect(text).not.toContain("Canary");
  });

  it("falls back to package.json unmarked when APP_VERSION is unknown or absent", async () => {
    await renderOpenMenu("unknown");
    expect(document.body.textContent ?? "").toContain(`v${pkg.version}`);
    expect(document.body.textContent ?? "").not.toContain("Canary");

    await dom.remount();

    await renderOpenMenu(undefined);
    expect(document.body.textContent ?? "").toContain(`v${pkg.version}`);
    expect(document.body.textContent ?? "").not.toContain("Canary");
  });
});
