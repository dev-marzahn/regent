import { readFileSync } from "node:fs";
import React, { act } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import pkg from "../../package.json" with { type: "json" };
import { resolveBuildInfo } from "../../src/lib/buildVersion.js";
import { getAppVersion } from "../../src/lib/appVersion.js";
import { buildKimiHeaders } from "../../open-sse/config/appConstants.js";
import { buildClineHeaders } from "../../open-sse/shared/clineAuth.js";
import { _resetReleaseCache, findUpdate, getReleases } from "../../src/lib/updates/releases.js";
import { parseVersion } from "../../src/lib/updates/version.js";
import { mountHappyDom } from "./helpers/happyDom.js";

vi.mock("@/shared/components/LanguageSwitcher", () => ({
  default: () => null,
}));

vi.mock("../../src/ui/frame/useUpdate", () => ({
  useUpdate: () => ({ info: null }),
}));

const h = React.createElement;
const ENV_KEYS = ["APP_VERSION", "REGENT_CHANNEL", "REGENT_RELEASE_VERSION", "REGENT_UPDATE_CHECK"];
const NOT_RELEASE_VERSIONS = [
  undefined,
  "",
  "latest",
  "102.12",
  "v102.12.0",
  "102.12.0-rc.1",
  "102.12.0+5.abc1234",
  "102.12.0\n",
];
const ORIGINAL_ENV = Object.fromEntries(ENV_KEYS.map((key) => [key, process.env[key]]));

function setEnv(key, value) {
  if (value === undefined) {
    delete process.env[key];
  } else {
    process.env[key] = value;
  }
}

function restoreServerEnv() {
  for (const key of ENV_KEYS) setEnv(key, ORIGINAL_ENV[key]);
}

async function resolveLayoutBuildInfo({ appVersion, channel, releaseVersion }) {
  setEnv("APP_VERSION", appVersion);
  setEnv("REGENT_CHANNEL", channel);
  setEnv("REGENT_RELEASE_VERSION", releaseVersion);
  vi.resetModules();
  const layout = await import("../../src/app/(dashboard)/layout.js");
  expect(layout.dynamic).toBe("force-dynamic");
  const element = layout.default({ children: null });
  return element.props.value;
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

  it("calls a build-metadata version nightly only on the nightly channel", () => {
    expect(resolveBuildInfo("102.11.0+5.abc1234", "102.11.0", "nightly").buildKind).toBe("nightly");
    for (const channel of [undefined, "", "canary", "Nightly", "stable"]) {
      expect(resolveBuildInfo("102.11.0+5.abc1234", "102.11.0", channel).buildKind).toBe("canary");
    }
    expect(resolveBuildInfo("102.11.0", "102.10.0", "nightly").buildKind).toBe("stable");
    expect(resolveBuildInfo(undefined, "102.11.0", "nightly").buildKind).toBe("stable");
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
    expect(resolveBuildInfo("unknown", "102.11.0+local.1", "nightly")).toEqual({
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
    restoreServerEnv();
    vi.resetModules();
  });

  it("keeps the update check of a prerelease build on package.json", () => {
    setEnv("APP_VERSION", "102.11.0+5.abc1234");
    setEnv("REGENT_RELEASE_VERSION", undefined);

    expect(getAppVersion()).toBe(pkg.version);
    const sameStable = [{ tag: `v${pkg.version}`, url: "https://example.invalid/same" }];
    expect(findUpdate(sameStable, getAppVersion())).toBeNull();

    const [major, minor] = pkg.version.split(".").map(Number);
    const nextStable = `${major}.${minor + 1}.0`;
    const releases = [
      { tag: `v${pkg.version}`, url: "https://example.invalid/same" },
      { tag: `v${nextStable}`, url: "https://example.invalid/next" },
    ];
    expect(findUpdate(releases, getAppVersion())).toEqual({
      version: nextStable,
      url: "https://example.invalid/next",
    });
  });

  it("offers a released image only versions newer than its release version", async () => {
    setEnv("REGENT_UPDATE_CHECK", "true");
    setEnv("REGENT_RELEASE_VERSION", "900.12.0");
    const own = { tag: "v900.12.0", url: "https://example.invalid/own" };
    const newer = { tag: "v900.13.0", url: "https://example.invalid/newer" };
    let published = [own];
    vi.resetModules();
    vi.doMock("@/lib/db/index.js", () => ({ getSettings: async () => ({}) }));
    vi.doMock("@/lib/updates/releases.js", async (importOriginal) => ({
      ...(await importOriginal()),
      getReleases: async () => published,
    }));
    try {
      const { GET } = await import("../../src/app/api/settings/updates/route.js");
      expect(await (await GET()).json()).toMatchObject({ current: "900.12.0", update: null });

      published = [newer, own];
      expect(await (await GET()).json()).toMatchObject({
        current: "900.12.0",
        update: { version: "900.13.0", url: newer.url },
      });
    } finally {
      vi.doUnmock("@/lib/db/index.js");
      vi.doUnmock("@/lib/updates/releases.js");
    }
  });

  async function sentVersions() {
    const requests = [];
    _resetReleaseCache();
    await getReleases({
      force: true,
      fetchImpl: async (_url, { headers }) => {
        requests.push(headers);
        return Response.json([]);
      },
    });
    _resetReleaseCache();
    const cline = buildClineHeaders("clp_test");
    return {
      github: requests[0]["User-Agent"],
      kimi: buildKimiHeaders("device")["X-Msh-Version"],
      cline: [cline["User-Agent"], cline["X-CLIENT-VERSION"], cline["X-CORE-VERSION"]],
    };
  }

  const sentAs = (version) => ({
    github: `regent/${version}`,
    kimi: version,
    cline: [`Regent/${version}`, version, version],
  });

  it("sends the release version of a released image to GitHub and providers", async () => {
    setEnv("REGENT_UPDATE_CHECK", "true");
    setEnv("REGENT_RELEASE_VERSION", "102.12.0");
    expect(await sentVersions()).toEqual(sentAs("102.12.0"));
  });

  it.each(NOT_RELEASE_VERSIONS)(
    "sends the package version for release version %j",
    async (value) => {
      setEnv("REGENT_UPDATE_CHECK", "true");
      setEnv("REGENT_RELEASE_VERSION", value);
      expect(await sentVersions()).toEqual(sentAs(pkg.version));
    },
  );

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

async function renderOpenAccountMenu(dom, buildInfo) {
  const { BuildInfoProvider } = await import("../../src/ui/BuildTag.tsx");
  const { AccountMenu } = await import("../../src/ui/frame/AccountMenu.tsx");
  await act(async () => {
    dom.root.render(
      h(BuildInfoProvider, { value: buildInfo }, h(AccountMenu, { auth: {}, active: false })),
    );
  });
  const trigger = dom.container.querySelector('button[aria-label="Settings & account"]');
  await act(async () => {
    trigger.click();
  });
}

async function renderAbout(dom, buildInfo) {
  const { BuildInfoProvider } = await import("../../src/ui/BuildTag.tsx");
  const { About } =
    await import("../../src/app/(dashboard)/dashboard/profile/settings/General.tsx");
  await act(async () => {
    dom.root.render(h(BuildInfoProvider, { value: buildInfo }, h(About)));
  });
}

describe.each([
  ["the account menu", renderOpenAccountMenu],
  ["Settings › About", renderAbout],
])("build tag in %s", (_surface, render) => {
  let dom;

  beforeEach(() => {
    dom = mountHappyDom();
  });

  afterEach(async () => {
    await dom.cleanup();
    restoreServerEnv();
    vi.resetModules();
  });

  async function renderBuild(build) {
    await render(dom, await resolveLayoutBuildInfo(build));
    return document.body.textContent ?? "";
  }

  it("shows the release version untagged on a nightly released as stable", async () => {
    const text = await renderBuild({
      appVersion: "102.11.0+5.abc1234",
      channel: "nightly",
      releaseVersion: "102.12.0",
    });
    expect(text).toContain("v102.12.0");
    expect(text).not.toContain("102.11.0");
    expect(text).not.toContain("Canary");
    expect(text).not.toContain("Nightly");
  });

  it("keeps the nightly version and tag when the release version isn't one", async () => {
    for (const releaseVersion of NOT_RELEASE_VERSIONS) {
      const text = await renderBuild({
        appVersion: "102.11.0+5.abc1234",
        channel: "nightly",
        releaseVersion,
      });
      expect(text).toContain("v102.11.0+5.abc1234");
      expect(text).toContain("Nightly");
      await dom.remount();
    }
  });

  it("shows the full canary version and the Canary tag on a canary build", async () => {
    const text = await renderBuild({ appVersion: "102.11.0+5.abc1234" });
    expect(text).toContain("v102.11.0+5.abc1234");
    expect(text).toContain("Canary");
    expect(text).not.toContain("Nightly");
  });

  it("shows the Nightly tag and not Canary when the server runs on the nightly channel", async () => {
    const text = await renderBuild({ appVersion: "102.11.0+5.abc1234", channel: "nightly" });
    expect(text).toContain("v102.11.0+5.abc1234");
    expect(text).toContain("Nightly");
    expect(text).not.toContain("Canary");
  });

  it("shows a stable version untagged, even on the nightly channel", async () => {
    const text = await renderBuild({ appVersion: "102.11.0", channel: "nightly" });
    expect(text).toContain("v102.11.0");
    expect(text).not.toContain("Canary");
    expect(text).not.toContain("Nightly");
  });

  it("falls back to package.json untagged when APP_VERSION is unknown or absent", async () => {
    for (const appVersion of ["unknown", undefined]) {
      const text = await renderBuild({ appVersion, channel: "nightly" });
      expect(text).toContain(`v${pkg.version}`);
      expect(text).not.toContain("Canary");
      expect(text).not.toContain("Nightly");
      await dom.remount();
    }
  });
});
