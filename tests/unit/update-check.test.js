import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as fc from "fast-check";
import trayRuntime from "../../cli/hooks/trayRuntime.js";
import { getSkillRawUrl, getSkillBlobUrl } from "../../src/shared/constants/skills.js";
import { describe, expect, it, vi, beforeEach } from "vite-plus/test";
import { compareVersions, isEligibleUpdate, pickUpdate } from "../../src/lib/updates/version.js";
import { shouldFire, validateWebhookUrl, sendWebhook } from "../../src/lib/updates/webhook.js";
import {
  findUpdate,
  getReleases,
  updateCheckEnabled,
  _resetReleaseCache,
} from "../../src/lib/updates/releases.js";

vi.mock("@/lib/db/index.js", () => ({ getSettings: vi.fn(), updateSettings: vi.fn() }));
const { runUpdateCheck } = await import("../../src/lib/updates/service.js");

const semverArb = fc
  .record({
    major: fc.integer({ min: 99, max: 103 }),
    minor: fc.integer({ min: 0, max: 15 }),
    patch: fc.integer({ min: 0, max: 15 }),
    rc: fc.option(fc.integer({ min: 1, max: 12 }), { nil: null }),
  })
  .map((v) => ({
    ...v,
    str: `${v.major}.${v.minor}.${v.patch}${v.rc == null ? "" : `-rc.${v.rc}`}`,
  }));

describe("version comparison", () => {
  it("orders semver including prereleases as a total order", async () => {
    expect(compareVersions("100.1.0", "100.0.9")).toBe(1);
    expect(compareVersions("v100.0.0", "100.0.0")).toBe(0);
    expect(compareVersions("100.0.0-rc.1", "100.0.0")).toBe(-1);
    expect(compareVersions("100.0.0-rc.10", "100.0.0-rc.2")).toBe(1);
    expect(compareVersions("101.0.0", "100.99.99")).toBe(1);
    expect(compareVersions("100.0.0", "garbage")).toBe(1);
    expect(compareVersions("garbage", "100.0.0")).toBe(-1);
    expect(compareVersions("garbage", "nope")).toBe(0);

    await fc.assert(
      fc.property(semverArb, semverArb, semverArb, (a, b, c) => {
        expect(compareVersions(`v${a.str}`, a.str)).toBe(0);
        const ab = compareVersions(a.str, b.str);
        const ba = compareVersions(b.str, a.str);
        expect(ab).toBe(-ba || 0);
        if (ab <= 0 && compareVersions(b.str, c.str) <= 0) {
          expect(compareVersions(a.str, c.str)).toBeLessThanOrEqual(0);
        }
        const base = `${a.major}.${a.minor}.${a.patch}`;
        expect(compareVersions(`${base}-rc.1`, base)).toBe(-1);
        expect(compareVersions(`${a.major + 1}.${a.minor}.${a.patch}`, base)).toBe(1);
        expect(compareVersions(`${a.major}.${a.minor + 1}.${a.patch}`, base)).toBe(1);
        expect(compareVersions(`${a.major}.${a.minor}.${a.patch + 1}`, base)).toBe(1);
      }),
    );
  });

  it("only newer counts; prereleases only for prerelease builds; channel keeps the major", async () => {
    expect(isEligibleUpdate("100.1.0", "100.1.0")).toBe(false);
    expect(isEligibleUpdate("100.1.0", "100.0.5")).toBe(false);
    expect(isEligibleUpdate("100.1.0", "100.2.0-rc.1")).toBe(false);
    expect(isEligibleUpdate("100.2.0-rc.1", "100.2.0-rc.2")).toBe(true);
    expect(isEligibleUpdate("100.2.0-rc.1", "100.2.0")).toBe(true);
    expect(isEligibleUpdate("100.1.0", "101.0.0", { channel: "major" })).toBe(false);
    expect(isEligibleUpdate("100.1.0", "101.0.0", { channel: "any" })).toBe(true);
    expect(isEligibleUpdate("100.1.0", "garbage")).toBe(false);
    expect(isEligibleUpdate("garbage", "100.1.0")).toBe(false);

    await fc.assert(
      fc.property(semverArb, semverArb, fc.constantFrom("major", "any"), (cur, cand, channel) => {
        expect(isEligibleUpdate(cur.str, cur.str, { channel })).toBe(false);
        const eligible = isEligibleUpdate(cur.str, cand.str, { channel });
        if (eligible) {
          expect(isEligibleUpdate(cand.str, cur.str, { channel })).toBe(false);
          if (cur.rc == null) expect(cand.rc).toBeNull();
          if (channel === "major") expect(cand.major).toBe(cur.major);
        }
        const stableCur = `${cur.major}.${cur.minor}.${cur.patch}`;
        expect(isEligibleUpdate(stableCur, `${cur.major}.${cur.minor}.${cur.patch + 1}`, { channel })).toBe(true);
        expect(isEligibleUpdate(stableCur, `${cur.major}.${cur.minor + 1}.0-rc.1`, { channel })).toBe(false);
        expect(isEligibleUpdate(stableCur, `${cur.major + 1}.0.0`, { channel })).toBe(channel === "any");
      }),
    );
  });

  it("picks the highest eligible tag per channel", async () => {
    const sampleTags = ["v101.0.0", "v100.3.0", "v100.4.0-rc.1", "v100.2.1"];
    expect(pickUpdate("100.2.0", sampleTags, { channel: "any" })).toBe("101.0.0");
    expect(pickUpdate("100.2.0", sampleTags, { channel: "major" })).toBe("100.3.0");
    expect(pickUpdate("101.0.0", sampleTags, { channel: "any" })).toBeNull();
    expect(pickUpdate("100.2.0", null, { channel: "any" })).toBeNull();

    await fc.assert(
      fc.property(
        semverArb,
        fc.array(semverArb, { maxLength: 10 }),
        fc.constantFrom("major", "any"),
        (cur, list, channel) => {
          const tags = list.map((v) => `v${v.str}`);
          const picked = pickUpdate(cur.str, tags, { channel });
          if (picked !== null) {
            expect(list.map((v) => v.str)).toContain(picked);
            expect(picked).not.toBe(cur.str);
          }
          expect(pickUpdate(cur.str, [...tags].reverse(), { channel })).toBe(picked);
          expect(pickUpdate(cur.str, [...tags, "v0.0.1", `v${cur.str}`], { channel })).toBe(picked);
          const higherMajor = `${cur.major + 10}.0.0`;
          const withHigherMajor = pickUpdate(cur.str, [...tags, `v${higherMajor}`], { channel });
          if (channel === "major") {
            expect(withHigherMajor).toBe(picked);
          } else {
            expect(withHigherMajor).toBe(higherMajor);
          }
        },
      ),
    );
  });

  it("findUpdate returns the release notes URL", () => {
    const rel = [{ tag: "v100.3.0", url: "https://github.com/x/releases/tag/v100.3.0" }];
    expect(findUpdate(rel, "100.0.0")).toEqual({ version: "100.3.0", url: rel[0].url });
    expect(findUpdate(null, "100.0.0")).toBeNull();
  });
});

describe("repository downloads", () => {
  it("requests the pinned Apple Silicon tray and keeps the Intel binary on checksum mismatch", () => {
    const root = mkdtempSync(join(tmpdir(), "tray-"));
    const tray = join(root, "runtime/node_modules/systray2/traybin");
    const binary = join(tray, "tray_darwin_release");
    const platform = Object.getOwnPropertyDescriptor(process, "platform");
    const arch = Object.getOwnPropertyDescriptor(process, "arch");
    try {
      mkdirSync(tray, { recursive: true });
      writeFileSync(binary, "Intel tray");
      writeFileSync(
        join(root, "curl"),
        `#!/bin/sh
while [ "$1" != "-o" ]; do shift || exit 1; done
printf 'invalid download' > "$2"
printf '%s' "$3" > "$DATA_DIR/request"
`,
        { mode: 0o755 },
      );
      vi.stubEnv("DATA_DIR", root);
      vi.stubEnv("PATH", root);
      Object.defineProperty(process, "platform", { value: "darwin" });
      Object.defineProperty(process, "arch", { value: "arm64" });

      const result = trayRuntime.ensureArm64TrayBin();
      expect(readFileSync(join(root, "request"), "utf8")).toBe(
        "https://github.com/dev-marzahn/regent/releases/download/tray-binaries/tray_darwin_arm64",
      );
      expect(result.error).toMatch(/checksum mismatch/);
      expect(readFileSync(binary, "utf8")).toBe("Intel tray");
    } finally {
      Object.defineProperty(process, "platform", platform);
      Object.defineProperty(process, "arch", arch);
      vi.unstubAllEnvs();
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("links agents and readers to the same setup skill on master", () => {
    expect(getSkillRawUrl("regent")).toBe(
      "https://raw.githubusercontent.com/dev-marzahn/regent/refs/heads/master/skills/regent/SKILL.md",
    );
    expect(getSkillBlobUrl("regent")).toBe(
      "https://github.com/dev-marzahn/regent/blob/master/skills/regent/SKILL.md",
    );
  });
});

describe("release fetch", () => {
  beforeEach(() => _resetReleaseCache());

  it("can be turned off by env", () => {
    expect(updateCheckEnabled({ REGENT_UPDATE_CHECK: "false" })).toBe(false);
    expect(updateCheckEnabled({})).toBe(true);
  });

  it("checks the organisation repo and links to its releases when a tag has no URL", async () => {
    const fetchImpl = vi.fn(async () => Response.json([{ tag_name: "v102.1.0" }]));
    const releases = await getReleases({ fetchImpl });
    expect(fetchImpl).toHaveBeenCalledWith(
      "https://api.github.com/repos/dev-marzahn/regent/releases?per_page=30",
      expect.any(Object),
    );
    expect(releases).toEqual([{ tag: "v102.1.0", url: "https://github.com/dev-marzahn/regent/releases" }]);
  });

  it("caches, skips drafts, and fails silent", async () => {
    const fetchImpl = vi.fn(async () => ({
      ok: true,
      json: async () => [
        { tag_name: "v100.1.0", html_url: "u" },
        { tag_name: "v100.2.0", draft: true },
      ],
    }));
    expect(await getReleases({ fetchImpl })).toEqual([{ tag: "v100.1.0", url: "u" }]);
    await getReleases({ fetchImpl });
    expect(fetchImpl).toHaveBeenCalledTimes(1);

    _resetReleaseCache();
    expect(
      await getReleases({
        fetchImpl: async () => {
          throw new Error("offline");
        },
      }),
    ).toBeNull();
  });
});

describe("webhook URL validation", () => {
  it("allows https anywhere and http only on local hosts", () => {
    expect(validateWebhookUrl("https://coolify.example.com/api/v1/deploy?uuid=1").ok).toBe(true);
    expect(validateWebhookUrl("http://example.com/hook").ok).toBe(false);
    for (const h of [
      "http://192.168.1.5:8000/h",
      "http://localhost/h",
      "http://coolify/h",
      "http://nas.lan/h",
      "http://10.0.0.2/h",
    ]) {
      expect(validateWebhookUrl(h).ok, h).toBe(true);
    }
    expect(validateWebhookUrl("ftp://x/").ok).toBe(false);
    expect(validateWebhookUrl("https://u:p@x.com/").ok).toBe(false);
    expect(validateWebhookUrl("nope").ok).toBe(false);
  });
});

describe("webhook firing rules", () => {
  const base = { url: "https://hook", current: "100.1.0", channel: "major" };
  it("fires only for newer, on-channel, not-yet-called versions", () => {
    expect(shouldFire({ ...base, candidate: "100.2.0" })).toBe(true);
    expect(shouldFire({ ...base, candidate: "100.1.0" })).toBe(false);
    expect(shouldFire({ ...base, candidate: "100.0.9" })).toBe(false);
    expect(shouldFire({ ...base, candidate: "101.0.0" })).toBe(false);
    expect(shouldFire({ ...base, channel: "any", candidate: "101.0.0" })).toBe(true);
    expect(shouldFire({ ...base, candidate: "100.2.0", lastVersion: "100.2.0" })).toBe(false);
    expect(shouldFire({ ...base, candidate: "100.3.0", lastVersion: "100.2.0" })).toBe(true);
    expect(shouldFire({ ...base, url: "", candidate: "100.2.0" })).toBe(false);
  });

  it("calls the hook once per version, even when the call failed", async () => {
    const store = {
      updateWebhookUrl: "https://hook.example/deploy",
      updateWebhookChannel: "major",
    };
    const send = vi.fn(async () => ({ ok: false, error: "Answered 500" }));
    const deps = {
      current: "100.1.0",
      getReleasesFn: async () => [
        { tag: "v100.2.0", url: "u" },
        { tag: "v101.0.0", url: "u" },
      ],
      getSettingsFn: async () => store,
      updateSettingsFn: async (p) => Object.assign(store, p),
      send,
    };
    await runUpdateCheck({ deps });
    await runUpdateCheck({ deps });
    expect(send).toHaveBeenCalledTimes(1);
    expect(send.mock.calls[0][1]).toEqual({ version: "100.2.0", current: "100.1.0" });
    expect(store.updateWebhookLastVersion).toBe("100.2.0");
    expect(store.updateWebhookLastResult.ok).toBe(false);
  });

  it("posts version info only and does not follow redirects", async () => {
    const fetchImpl = vi.fn(async () => ({ status: 302 }));
    const r = await sendWebhook(
      "https://hook.example/d",
      { version: "100.2.0", current: "100.1.0" },
      { fetchImpl },
    );
    expect(r.ok).toBe(false);
    expect(r.error).toMatch(/Redirect/);
    const [, init] = fetchImpl.mock.calls[0];
    expect(init.redirect).toBe("manual");
    expect(JSON.parse(init.body)).toEqual({
      event: "regent.update",
      version: "100.2.0",
      current: "100.1.0",
    });
    expect(init.headers.Authorization).toBeUndefined();
    await sendWebhook(
      "https://hook.example/d",
      { version: "1", current: "1" },
      { fetchImpl, token: "t0k" },
    );
    expect(fetchImpl.mock.calls[1][1].headers.Authorization).toBe("Bearer t0k");
  });
});
