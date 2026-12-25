import { execFileSync } from "node:child_process";
import fs from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vite-plus/test";

const require = createRequire(import.meta.url);
const { parseLauncherArgs } = require("../../cli/src/cli/utils/launcherArgs.js");
const { TOOL_IDS } = require("../../cli/src/cli/commands/connectTools.js");

const VERSION_LINE = /^(\d+\.\d+\.\d+|development build)\n$/;
const CLI_PATH = path.resolve(import.meta.dirname, "../../cli/cli.js");
const inTerminal = (...argv) => parseLauncherArgs(argv, { hasTerminal: true });
const withoutTerminal = (...argv) => parseLauncherArgs(argv, { hasTerminal: false });

describe("regent launcher arguments", () => {
  it.each([
    ["--port", "8080", "--host", "127.0.0.1", "--log", "--tray"],
    ["-p", "8080", "-H", "127.0.0.1", "-l", "-t"],
  ])("reads every start option from %s %s %s %s %s %s", (...argv) => {
    expect(inTerminal(...argv)).toEqual({
      port: 8080,
      host: "127.0.0.1",
      showLog: true,
      trayMode: true,
    });
  });

  it("listens on the documented defaults when a value is missing or not a number", () => {
    const defaults = inTerminal();
    expect(defaults).toMatchObject({ port: 20128, host: "0.0.0.0" });
    expect(inTerminal("--port", "abc", "--host")).toEqual(defaults);
  });

  it.each(["--no-browser", "-n"])("still starts for a script that passes %s", (flag) => {
    expect(inTerminal(flag, "--port", "8080")).toEqual(inTerminal("--port", "8080"));
  });

  it("falls back to the tray when relaunched without a terminal to show the menu in", () => {
    expect(withoutTerminal("--skip-update").trayMode).toBe(true);
    expect(inTerminal("--skip-update").trayMode).toBe(false);
    expect(withoutTerminal().trayMode).toBe(false);
  });

  it("names every tool connect can set up in the help", () => {
    const connectEntry = inTerminal("--help")
      .output.split("  connect <server-url>")[1]
      .split("  show [tool…]")[0];
    const listed = connectEntry.split("Tools: ")[1].trim().split(", ");
    expect(listed).toEqual(TOOL_IDS);
  });

  it("prints the version even after other options", () => {
    const { output } = inTerminal("--tray", "--version");
    expect(`${output}\n`).toMatch(VERSION_LINE);
  });
});

describe("regent --help and --version", () => {
  let home;
  let dataDir;

  beforeEach(() => {
    home = fs.mkdtempSync(path.join(os.tmpdir(), "regent-help-home-"));
    dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "regent-help-data-"));
  });

  afterEach(() => {
    fs.rmSync(home, { recursive: true, force: true });
    fs.rmSync(dataDir, { recursive: true, force: true });
  });

  it.each([
    ["--help", /Usage: regent \[options\]/],
    ["-h", /Usage: regent \[options\]/],
    ["--version", VERSION_LINE],
    ["-v", VERSION_LINE],
  ])("%s prints and leaves the home and data folders empty", (flag, text) => {
    const stdout = execFileSync(process.execPath, [CLI_PATH, flag], {
      encoding: "utf8",
      env: { HOME: home, USERPROFILE: home, APPDATA: home, DATA_DIR: dataDir, PATH: "" },
    });

    expect(stdout).toMatch(text);
    expect(fs.readdirSync(home)).toEqual([]);
    expect(fs.readdirSync(dataDir)).toEqual([]);
  });
});
