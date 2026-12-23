import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";

const require = createRequire(import.meta.url);
const childProcess = require("child_process");
const fs = require("fs");

const script = resolve("cli/scripts/buildTrayArm64.js");
const runtime = resolve("cli/hooks/trayRuntime.js");
const output = resolve("cli/.tray-build/tray_darwin_arm64");
const arm64Binary = Buffer.from([0xcf, 0xfa, 0xed, 0xfe, 0x0c, 0, 0, 1]);
const arm64Sha256 = createHash("sha256").update(arm64Binary).digest("hex");
const platform = Object.getOwnPropertyDescriptor(process, "platform");

let scratch;
let exitHandlers;

beforeEach(() => {
  scratch = mkdtempSync(join(tmpdir(), "tray-build-"));
  exitHandlers = [];
  Object.defineProperty(process, "platform", { ...platform, value: "darwin" });
  vi.spyOn(process, "on").mockImplementation((_event, handler) => exitHandlers.push(handler));
});

afterEach(() => {
  exitHandlers.forEach((handler) => handler());
  vi.restoreAllMocks();
  Object.defineProperty(process, "platform", platform);
  rmSync(scratch, { recursive: true, force: true });
});

function keepFilesInScratch(pinnedSha256) {
  const scratchFiles = new Map([
    [output, join(scratch, "tray")],
    [runtime, join(scratch, "trayRuntime.js")],
  ]);
  writeFileSync(
    scratchFiles.get(runtime),
    readFileSync(runtime, "utf8").replace(/[0-9a-f]{64}/, pinnedSha256),
  );
  for (const method of ["openSync", "readFileSync", "statSync"]) {
    const original = fs[method];
    vi.spyOn(fs, method).mockImplementation((file, ...rest) =>
      original(scratchFiles.get(file) ?? file, ...rest),
    );
  }
  return scratchFiles.get(output);
}

function buildTray({ pinnedSha256 = arm64Sha256, goInstalled = true }) {
  const binary = keepFilesInScratch(pinnedSha256);
  vi.spyOn(childProcess, "execFileSync").mockReturnValue("");
  vi.spyOn(childProcess, "spawnSync").mockImplementation((command, args) => {
    if (command === "go" && !goInstalled) return { status: null };
    if (command === "go" && args[0] === "build") writeFileSync(binary, arm64Binary);
    return { status: 0, stdout: "", stderr: "" };
  });
  const lines = [];
  vi.spyOn(console, "log").mockImplementation((line) => lines.push(line));
  vi.spyOn(console, "error").mockImplementation((line) => lines.push(line));
  let exitCode = 0;
  vi.spyOn(process, "exit").mockImplementation((code) => {
    exitCode = code;
    throw new Error("exited");
  });
  delete require.cache[script];
  try {
    require(script);
  } catch (error) {
    if (error.message !== "exited") throw error;
  }
  return { exitCode, printed: lines.join("\n") };
}

it("a tray build with another checksum fails and offers no upload", () => {
  const { exitCode, printed } = buildTray({ pinnedSha256: "0".repeat(64) });
  expect(exitCode).toBe(1);
  expect(printed).toContain(arm64Sha256);
  expect(printed).toContain("Go 1.27.1");
  expect(printed).not.toContain("gh release upload");
});

it("a tray build with the pinned checksum offers the upload", () => {
  const { exitCode, printed } = buildTray({});
  expect(exitCode).toBe(0);
  expect(printed).toContain("gh release upload tray-binaries");
});

it("without Go, the tray build asks for the pinned version", () => {
  const { exitCode, printed } = buildTray({ goInstalled: false });
  expect(exitCode).toBe(1);
  expect(printed).toContain("go@1.27.1");
});
