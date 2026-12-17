import * as fc from "fast-check";
import { describe, expect, it } from "vite-plus/test";
import {
  compareVersions,
  floatingTags,
  highestStable,
  parseVersion,
  previousTag,
} from "../../scripts/ci/floating-tags.mjs";

const semverTuple = fc.tuple(
  fc.integer({ min: 99, max: 105 }),
  fc.integer({ min: 0, max: 20 }),
  fc.integer({ min: 0, max: 20 }),
);

const fmt = ([maj, min, pat]) => `${maj}.${min}.${pat}`;

describe("floatingTags", () => {
  it("handles backports, new majors, numeric minor order, and missing self tag", () => {
    expect(floatingTags("100.7.1", ["v100.7.0", "v101.0.0", "v101.0.1", "v100.7.1"])).toEqual([
      "100",
      "100.7",
    ]);
    expect(floatingTags("100.6.1", ["v100.6.0", "v100.7.0", "v101.0.0", "v100.6.1"])).toEqual([
      "100.6",
    ]);
    expect(floatingTags("101.0.2", ["v100.7.0", "v101.0.0", "v101.0.1", "v101.0.2"])).toEqual([
      "latest",
      "101",
      "101.0",
    ]);
    expect(floatingTags("v101.1.0", ["v101.0.0"])).toEqual(["latest", "101", "101.1"]);
    expect(floatingTags("101.0.0", ["v101.0.0", "v101.0.1"])).toEqual([]);
    expect(floatingTags("100.10.0", ["v100.9.0", "v100.10.0", "v100.9.1"])).toEqual([
      "latest",
      "100",
      "100.10",
    ]);
    expect(floatingTags("100.9.1", ["v100.9.0", "v100.10.0", "v100.9.1"])).toEqual(["100.9"]);
    expect(floatingTags("102.0.0", ["v100.7.1", "v101.0.1", "v102.0.0"])).toEqual([
      "latest",
      "102",
      "102.0",
    ]);
  });

  it("satisfies scope-hierarchy, prefix, noise, and higher-major invariants", async () => {
    await fc.assert(
      fc.property(
        semverTuple,
        fc.array(semverTuple, { maxLength: 12 }),
        fc.array(semverTuple, { maxLength: 4 }),
        (target, stables, prereleases) => {
          const ver = fmt(target);
          const majTag = String(target[0]);
          const minTag = `${target[0]}.${target[1]}`;
          const baseTags = stables.map((t) => `v${fmt(t)}`);
          const noisyTags = [
            ...baseTags,
            ...prereleases.map((t) => `v${fmt(t)}-rc.1`),
            "vnext",
            "v1.2",
            "release-200.0.0",
          ];

          const result = floatingTags(ver, baseTags);
          expect(floatingTags(`v${ver}`, baseTags)).toEqual(result);
          expect(floatingTags(ver, noisyTags)).toEqual(result);

          const allowed = ["latest", majTag, minTag];
          expect(result).toEqual(allowed.filter((t) => result.includes(t)));
          if (result.includes("latest")) expect(result).toContain(majTag);
          if (result.includes(majTag)) expect(result).toContain(minTag);

          const withHigherMajor = floatingTags(ver, [...baseTags, `v${target[0] + 10}.0.0`]);
          expect(withHigherMajor).toEqual(result.filter((t) => t !== "latest"));
        },
      ),
    );
  });

  it("returns no floating tags for prereleases or malformed versions", () => {
    expect(floatingTags("102.0.0-rc.1", ["v101.0.0", "v102.0.0-rc.1"])).toEqual([]);
    expect(floatingTags("not-a-version", ["v100.0.0"])).toEqual([]);
  });
});

describe("compareVersions", () => {
  const cmp = (a, b) => Math.sign(compareVersions(parseVersion(a), parseVersion(b)));

  it("defines a total order with numeric minor/patch and prerelease precedence", async () => {
    expect(cmp("100.10.0", "100.9.0")).toBe(1);
    expect(cmp("100.0.10", "100.0.9")).toBe(1);
    expect(cmp("1.0.0-rc.1", "1.0.0")).toBe(-1);
    expect(cmp("1.0.0", "1.0.0-rc.1")).toBe(1);
    expect(cmp("1.0.0-rc.2", "1.0.0-rc.10")).toBe(-1);
    expect(cmp("1.0.0-rc.10", "1.0.0-rc.2")).toBe(1);
    expect(cmp("1.0.0-alpha", "1.0.0-alpha.1")).toBe(-1);
    expect(cmp("1.0.0-alpha.1", "1.0.0-alpha")).toBe(1);
    expect(cmp("1.0.0-1", "1.0.0-alpha")).toBe(-1);
    expect(cmp("1.0.0-alpha", "1.0.0-1")).toBe(1);
    expect(cmp("1.0.0-beta", "1.0.0-alpha")).toBe(1);
    expect(cmp("1.0.0-alpha", "1.0.0-beta")).toBe(-1);
    expect(cmp("v1.2.3", "1.2.3")).toBe(0);
    expect(cmp(" 1.2.3 ", "1.2.3")).toBe(0);

    await fc.assert(
      fc.property(semverTuple, semverTuple, semverTuple, (a, b, c) => {
        const sa = fmt(a);
        const sb = fmt(b);
        const sc = fmt(c);
        expect(cmp(sa, `v${sa}`)).toBe(0);
        expect(cmp(sa, sb)).toBe(-cmp(sb, sa) || 0);
        if (cmp(sa, sb) <= 0 && cmp(sb, sc) <= 0) expect(cmp(sa, sc)).toBeLessThanOrEqual(0);
        expect(cmp(`${a[0] + 1}.${a[1]}.${a[2]}`, sa)).toBe(1);
        expect(cmp(`${a[0]}.${a[1] + 1}.${a[2]}`, sa)).toBe(1);
        expect(cmp(`${a[0]}.${a[1]}.${a[2] + 1}`, sa)).toBe(1);
        expect(cmp(`${sa}-rc.1`, sa)).toBe(-1);
      }),
    );
  });
});

describe("highestStable / previousTag", () => {
  const tags = ["v100.7.0", "v101.0.0", "v101.0.1", "v100.7.1", "v102.0.0-rc.1", "v100.10.0"];

  it("finds the highest stable tag", () => {
    expect(highestStable(tags)).toBe("v101.0.1");
    expect(highestStable([])).toBeNull();
  });

  it("diffs a backport against the previous patch, not the newest release", () => {
    expect(previousTag("v100.7.1", tags)).toBe("v100.7.0");
    expect(previousTag("v101.0.2", tags)).toBe("v101.0.1");
    expect(previousTag("v100.10.0", tags)).toBe("v100.7.1");
  });

  it("stable releases skip prereleases; prereleases may diff against one", () => {
    expect(previousTag("v102.0.0", tags)).toBe("v101.0.1");
    expect(previousTag("v102.0.0-rc.2", tags)).toBe("v102.0.0-rc.1");
    expect(previousTag("v100.0.0", tags)).toBeNull();
  });
});
