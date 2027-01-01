// @module-tag kind/slow
// @module-tag feature/tooling
import React, { act } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";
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

const updateHook = vi.hoisted(() => ({ info: null }));
vi.mock("../../src/ui/frame/useUpdate", () => ({
  useUpdate: () => updateHook,
}));

const h = React.createElement;
const ENV_KEYS = ["APP_VERSION", "APP_CHANNEL", "REGENT_UPDATE_CHECK", "REGENT_CHECKOUT_VERSION"];
const CHECKOUT_VERSION = "102.10.0";
const NOT_VERSIONS = [undefined, "", "latest", "102.12"];
const VERSIONS_ON_102_12_0 = [
  "102.12.0",
  "v102.12.0",
  "102.12.0\n",
  "102.12.0-rc.1",
  "102.12.0+5.abc1234",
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

function setBuild(appVersion, channel) {
  setEnv("APP_VERSION", appVersion);
  setEnv("APP_CHANNEL", channel);
}

async function resolveLayoutBuildInfo({ appVersion, channel, checkoutVersion }) {
  setBuild(appVersion, channel);
  setEnv("REGENT_CHECKOUT_VERSION", checkoutVersion);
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

  it("falls back to the checkout's version when APP_VERSION is absent or invalid", () => {
    for (const invalid of [undefined, null, "", "   ", "unknown", "not-a-version", "102.11.0+"]) {
      expect(resolveBuildInfo(invalid, "102.11.0")).toEqual({
        version: "102.11.0",
        buildKind: "stable",
      });
    }
  });

  it("calls a build with neither version a development build, whatever its channel", () => {
    expect(resolveBuildInfo("unknown", "", "nightly")).toEqual({
      version: null,
      buildKind: "development",
    });
  });
});

describe("build version wiring", () => {
  afterEach(() => {
    restoreServerEnv();
    vi.resetModules();
  });

  it.each(["canary", "nightly"])("offers a %s only releases newer than its own", (channel) => {
    setBuild("102.12.0+5.abc1234", channel);
    const own = { tag: "v102.12.0", url: "https://example.invalid/own" };
    const next = { tag: "v102.13.0", url: "https://example.invalid/next" };

    expect(findUpdate([own], getAppVersion())).toBeNull();
    expect(findUpdate([own, next], getAppVersion())).toEqual({
      version: "102.13.0",
      url: next.url,
    });
  });

  it("offers a development build nothing and never calls its redeploy hook", async () => {
    setBuild(undefined, undefined);
    const releases = [{ tag: "v102.13.0", url: "https://example.invalid/next" }];
    expect(findUpdate(releases, getAppVersion())).toBeNull();

    vi.resetModules();
    vi.doMock("@/lib/db/index.js", () => ({ getSettings: vi.fn(), updateSettings: vi.fn() }));
    try {
      const { runUpdateCheck } = await import("../../src/lib/updates/service.js");
      const send = vi.fn();
      await runUpdateCheck({
        deps: {
          getReleasesFn: async () => releases,
          getSettingsFn: async () => ({
            updateWebhookUrl: "https://example.invalid/hook",
            updateWebhookChannel: "any",
          }),
          updateSettingsFn: async () => {},
          send,
        },
      });
      expect(send).not.toHaveBeenCalled();
    } finally {
      vi.doUnmock("@/lib/db/index.js");
    }
  });

  it("offers a released image only versions newer than its release version", async () => {
    setEnv("REGENT_UPDATE_CHECK", "true");
    setBuild("900.12.0", "release");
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

  it.each(VERSIONS_ON_102_12_0)(
    "sends 102.12.0 to GitHub and providers for %j",
    async (version) => {
      setEnv("REGENT_UPDATE_CHECK", "true");
      setEnv("REGENT_CHECKOUT_VERSION", CHECKOUT_VERSION);
      setBuild(version, "canary");
      expect(await sentVersions()).toEqual(sentAs("102.12.0"));
    },
  );

  it.each(NOT_VERSIONS)("sends the checkout's version when APP_VERSION is %j", async (version) => {
    setEnv("REGENT_UPDATE_CHECK", "true");
    setEnv("REGENT_CHECKOUT_VERSION", CHECKOUT_VERSION);
    setBuild(version, "release");
    expect(await sentVersions()).toEqual(sentAs(CHECKOUT_VERSION));
  });

  it("sends the first Regent release from a development build", async () => {
    setEnv("REGENT_UPDATE_CHECK", "true");
    setBuild(undefined, undefined);
    expect(await sentVersions()).toEqual(sentAs("100.0.0"));
  });

  it.each([
    [CHECKOUT_VERSION, CHECKOUT_VERSION],
    [null, ""],
  ])(
    "builds in only the checkout's version, %j, and leaves the rest to the running server",
    async (releaseVersion, builtIn) => {
      setBuild("102.11.0+5.abc1234", "nightly");
      vi.resetModules();
      vi.doMock("../../scripts/release-tag.cjs", () => ({
        newestReleaseVersion: () => releaseVersion,
      }));
      try {
        const { default: nextConfig } = await import("../../next.config.mjs");
        expect(nextConfig.env).toEqual({ REGENT_CHECKOUT_VERSION: builtIn });
      } finally {
        vi.doUnmock("../../scripts/release-tag.cjs");
      }
    },
  );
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

  it("shows a release's own version untagged", async () => {
    const text = await renderBuild({ appVersion: "900.12.0", channel: "release" });
    expect(text).toContain("v900.12.0");
    expect(text).not.toContain("Canary");
    expect(text).not.toContain("Nightly");
  });

  it("shows the full canary version and the Canary tag on a canary build", async () => {
    const text = await renderBuild({ appVersion: "102.11.0+5.abc1234", channel: "canary" });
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

  it("shows a checkout's version untagged when APP_VERSION is unknown or absent", async () => {
    for (const appVersion of ["unknown", undefined]) {
      const text = await renderBuild({
        appVersion,
        channel: "nightly",
        checkoutVersion: CHECKOUT_VERSION,
      });
      expect(text).toContain(`v${CHECKOUT_VERSION}`);
      expect(text).not.toContain("Canary");
      expect(text).not.toContain("Nightly");
      await dom.remount();
    }
  });

  it("shows a development build without a version or a tag", async () => {
    const text = await renderBuild({ channel: "nightly" });
    expect(text).toMatch(/Development build( · )?based on 9router/);
    expect(text).not.toContain("Nightly");
  });
});

describe("Settings › Updates", () => {
  let dom;

  beforeEach(() => {
    dom = mountHappyDom();
  });

  afterEach(async () => {
    updateHook.info = null;
    await dom.cleanup();
  });

  async function renderUpdates(info) {
    updateHook.info = { update: null, webhook: { set: true, channel: "major" }, ...info };
    const { Updates } =
      await import("../../src/app/(dashboard)/dashboard/profile/settings/Updates.tsx");
    await act(async () => {
      dom.root.render(h(Updates));
    });
    return dom.container.textContent;
  }

  it("says that a development build never calls the hook, also with the check off", async () => {
    for (const checkEnabled of [true, false]) {
      const text = await renderUpdates({ current: null, checkEnabled });
      expect(text).toContain("Only releases with the same major version. A new major version");
      expect(text).toContain("This is a development build, so new releases never call the hook.");
      expect(text).not.toContain("Update checks are off");
    }
  });

  it("names the followed major version, and says when the check is off", async () => {
    const on = await renderUpdates({ current: "102.12.0", checkEnabled: true });
    expect(on).toContain("Only releases in v102.x. A new major version");
    expect(on).not.toContain("the hook is never called");
    const off = await renderUpdates({ current: "102.12.0", checkEnabled: false });
    expect(off).toContain(
      "Update checks are off (REGENT_UPDATE_CHECK=false), so the hook is never called.",
    );
  });
});
