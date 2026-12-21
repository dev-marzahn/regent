import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it, vi } from "vite-plus/test";
import {
  NIGHTLY_CHANNEL_ENV,
  exitCodeFor,
  imagePlatforms,
  isNightlyChannelImage,
  matchesImageRevision,
} from "../../scripts/ci/nightly-image.mjs";

const scriptsDir = path.join(import.meta.dirname, "../../scripts/ci");
const script = path.join(scriptsDir, "nightly-image.mjs");
const SHA_A = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
const SHA_B = "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb";
const PLATFORMS = ["linux/amd64", "linux/arm64"];
const LAYERS = { "linux/amd64": ["sha256:base-amd64", "sha256:app-amd64"], "linux/arm64": ["sha256:base-arm64", "sha256:app-arm64"] };

function image({ revision = SHA_A, env = ["PATH=/usr/bin"], layers = ["sha256:layer"] } = {}) {
  return {
    config: { Env: env, Labels: { "org.opencontainers.image.revision": revision } },
    rootfs: { type: "layers", diff_ids: layers },
  };
}

function index(build) {
  return Object.fromEntries(PLATFORMS.map((platform) => [platform, build(platform)]));
}

const canary = index((platform) => image({ layers: LAYERS[platform] }));
const nightly = index((platform) => image({ env: ["PATH=/usr/bin", NIGHTLY_CHANNEL_ENV], layers: LAYERS[platform] }));

describe("matchesImageRevision", () => {
  it("matches when every platform in a multi-arch index carries the tested commit", () => {
    expect(matchesImageRevision(canary, SHA_A)).toBe(true);
    expect(matchesImageRevision(canary, SHA_B)).toBe(false);
  });

  it("refuses when any platform disagrees, lacks the label, or uses non-OCI shapes", () => {
    const mixed = { ...canary, "linux/arm64": image({ revision: SHA_B }) };
    const partial = { ...canary, "linux/arm64": { config: { Labels: {} } } };
    const uppercase = { Config: { Labels: { "org.opencontainers.image.revision": SHA_A } } };
    expect(matchesImageRevision(mixed, SHA_A)).toBe(false);
    expect(matchesImageRevision(partial, SHA_A)).toBe(false);
    expect(matchesImageRevision(uppercase, SHA_A)).toBe(false);
    expect(matchesImageRevision({ "linux/amd64": {} }, SHA_A)).toBe(false);
  });

  it("supports single-arch image configs and rejects invalid JSON or commit SHAs", () => {
    expect(matchesImageRevision(image(), SHA_A)).toBe(true);
    expect(matchesImageRevision("not-json", SHA_A)).toBe(false);
    expect(matchesImageRevision(image(), "short")).toBe(false);
  });
});

describe("imagePlatforms", () => {
  it("lists every platform of a multi-arch index in a stable order", () => {
    const reversed = Object.fromEntries(Object.entries(canary).toReversed());
    expect(imagePlatforms(JSON.stringify(reversed))).toEqual(PLATFORMS);
  });

  it("names a single-arch image by its os, architecture and variant", () => {
    expect(imagePlatforms({ os: "linux", architecture: "arm", variant: "v7", ...image() })).toEqual(["linux/arm/v7"]);
  });

  it("finds no platform in unreadable output", () => {
    expect(imagePlatforms("not-json")).toEqual([]);
    expect(imagePlatforms({ "linux/amd64": {} })).toEqual([]);
  });
});

describe("isNightlyChannelImage", () => {
  const expected = { commit: SHA_A, canary };

  it("accepts the canary's layers with the channel set on every platform at the tested commit", () => {
    expect(isNightlyChannelImage(nightly, expected)).toBe(true);
  });

  it("refuses a platform without the channel, a missing platform or another commit", () => {
    const unlayered = { ...nightly, "linux/arm64": canary["linux/arm64"] };
    const amd64Only = { "linux/amd64": nightly["linux/amd64"] };
    const otherCommit = index((platform) =>
      image({ revision: SHA_B, env: [NIGHTLY_CHANNEL_ENV], layers: LAYERS[platform] }),
    );
    expect(isNightlyChannelImage(unlayered, expected)).toBe(false);
    expect(isNightlyChannelImage(amd64Only, expected)).toBe(false);
    expect(isNightlyChannelImage(otherCommit, expected)).toBe(false);
    expect(isNightlyChannelImage("not-json", expected)).toBe(false);
  });

  it("refuses an image rebuilt at the same commit whose layers differ from the canary's", () => {
    const rebuilt = index((platform) =>
      image({ env: [NIGHTLY_CHANNEL_ENV], layers: [LAYERS[platform][0], "sha256:rebuilt-app"] }),
    );
    const extraLayer = index((platform) =>
      image({ env: [NIGHTLY_CHANNEL_ENV], layers: [...LAYERS[platform], "sha256:extra"] }),
    );
    const swapped = index((platform) =>
      image({ env: [NIGHTLY_CHANNEL_ENV], layers: LAYERS[platform === "linux/amd64" ? "linux/arm64" : "linux/amd64"] }),
    );
    expect(isNightlyChannelImage(rebuilt, expected)).toBe(false);
    expect(isNightlyChannelImage(extraLayer, expected)).toBe(false);
    expect(isNightlyChannelImage(swapped, expected)).toBe(false);
    expect(isNightlyChannelImage(nightly, { commit: SHA_A, canary: "not-json" })).toBe(false);
  });
});

describe("nightly-image CLI", () => {
  const exitCode = (args, payload) => exitCodeFor(args, () => JSON.stringify(payload));

  it("matches the canary's commit and prints the platforms the channel layer is built for", () => {
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    expect(exitCode(["match", SHA_A], canary)).toBe(0);
    expect(exitCode(["match", SHA_B], canary)).toBe(1);
    expect(exitCode(["platforms"], canary)).toBe(0);
    expect(log).toHaveBeenCalledWith("linux/amd64,linux/arm64");
    expect(exitCode(["platforms"], {})).toBe(1);
    log.mockRestore();
  });

  it("verifies the pushed nightly image against the canary file and refuses a malformed call", () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const canaryFile = path.join(mkdtempSync(path.join(tmpdir(), "nightly-image-")), "canary.json");
    writeFileSync(canaryFile, JSON.stringify(canary));
    expect(exitCode(["verify", SHA_A, canaryFile], nightly)).toBe(0);
    expect(exitCode(["verify", SHA_A, canaryFile], canary)).toBe(1);
    expect(exitCode(["verify", SHA_A], nightly)).toBe(2);
    expect(exitCode(["deploy"], nightly)).toBe(2);
    error.mockRestore();
  });

  it("exits with the verdict when run as a script on stdin", () => {
    const run = (args) => spawnSync(process.execPath, [script, ...args], { input: JSON.stringify(canary) });
    expect(run(["match", SHA_A]).status).toBe(0);
    expect(run(["match", SHA_B]).status).toBe(1);
  });
});

describe("nightly-image.Dockerfile", () => {
  it("only sets the channel on top of the canary image, adding no layer", () => {
    const instructions = readFileSync(path.join(scriptsDir, "nightly-image.Dockerfile"), "utf8")
      .split("\n")
      .map((line) => line.trim())
      .filter((line) => line && !line.startsWith("#"));
    expect(instructions).toEqual(["ARG CANARY_IMAGE", "FROM ${CANARY_IMAGE}", `ENV ${NIGHTLY_CHANNEL_ENV}`]);
  });
});
