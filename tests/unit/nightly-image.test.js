import { execFileSync } from "node:child_process";
import path from "node:path";
import { describe, expect, it } from "vite-plus/test";
import { extractImageRevisions, matchesImageRevision } from "../../scripts/ci/nightly-image.mjs";

const script = path.join(import.meta.dirname, "../../scripts/ci/nightly-image.mjs");
const SHA_A = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
const SHA_B = "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb";

describe("matchesImageRevision", () => {
  it("matches when every platform in a multi-arch index carries the tested commit", () => {
    const multiArch = {
      "linux/amd64": { config: { Labels: { "org.opencontainers.image.revision": SHA_A } } },
      "linux/arm64": { config: { Labels: { "org.opencontainers.image.revision": SHA_A } } },
    };
    expect(extractImageRevisions(multiArch)).toEqual([SHA_A, SHA_A]);
    expect(matchesImageRevision(multiArch, SHA_A)).toBe(true);
    expect(matchesImageRevision(multiArch, SHA_B)).toBe(false);
  });

  it("refuses when any platform disagrees, lacks the label, or uses non-OCI shapes", () => {
    const mixed = {
      "linux/amd64": { config: { Labels: { "org.opencontainers.image.revision": SHA_A } } },
      "linux/arm64": { config: { Labels: { "org.opencontainers.image.revision": SHA_B } } },
    };
    const partial = {
      "linux/amd64": { config: { Labels: { "org.opencontainers.image.revision": SHA_A } } },
      "linux/arm64": { config: { Labels: {} } },
    };
    const uppercase = {
      Config: { Labels: { "org.opencontainers.image.revision": SHA_A } },
    };
    expect(matchesImageRevision(mixed, SHA_A)).toBe(false);
    expect(matchesImageRevision(partial, SHA_A)).toBe(false);
    expect(matchesImageRevision(uppercase, SHA_A)).toBe(false);
    expect(matchesImageRevision({ "linux/amd64": { config: { Labels: {} } } }, SHA_A)).toBe(false);
  });

  it("supports single-arch image configs and rejects invalid JSON or commit SHAs", () => {
    const singleArch = { config: { Labels: { "org.opencontainers.image.revision": SHA_A } } };
    expect(matchesImageRevision(singleArch, SHA_A)).toBe(true);
    expect(matchesImageRevision("not-json", SHA_A)).toBe(false);
    expect(matchesImageRevision(singleArch, "short")).toBe(false);
  });
});

describe("nightly-image CLI", () => {
  it("exits 0 on a matching stdin payload and non-zero on a mismatch", () => {
    const payload = JSON.stringify({
      "linux/amd64": { config: { Labels: { "org.opencontainers.image.revision": SHA_A } } },
    });
    expect(() =>
      execFileSync(process.execPath, [script, SHA_A], { input: payload, stdio: "pipe" }),
    ).not.toThrow();
    expect(() =>
      execFileSync(process.execPath, [script, SHA_B], { input: payload, stdio: "pipe" }),
    ).toThrow();
  });
});
