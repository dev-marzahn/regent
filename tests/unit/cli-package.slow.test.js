// @module-tag kind/slow
// @module-tag feature/tooling
import { execFileSync } from "node:child_process";
import { once } from "node:events";
import fs from "node:fs";
import { createRequire } from "node:module";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import { isolateGitEnv } from "./helpers/isolatedGitEnv.js";
import { createScratchRepo } from "./helpers/scratchRepo.js";

const require = createRequire(import.meta.url);
const { buildAndPublishCli, packCli } = require("../../cli/scripts/pack-cli.js");
const { writeBundledVersion } = require("../../cli/src/cli/utils/launcherVersion.js");

isolateGitEnv();

const REPO_DIR = path.resolve(import.meta.dirname, "../..");
const CLI_DIR = path.join(REPO_DIR, "cli");
const NODE_MODULES = path.join(REPO_DIR, "node_modules");
const NOT_IN_A_CHECKOUT = new Set(["app", "node_modules", ".build-home"]);
const LAUNCHER_TIMEOUT_MS = 10_000;
const LAST_MENU_ITEM = "\x1b[A\r";
const ANSWERING_SERVER = `
  require("node:http")
    .createServer((_request, response) => response.end("{}"))
    .listen(process.env.PORT, process.env.HOSTNAME);
`;
const RECORDING_NPM = `
if [ "$1" = publish ]; then
  version=$(sed -n 's/.*"version": "\\(.*\\)".*/\\1/p' "$2/package.json")
  echo "publish $version" >> npm-calls
else
  echo "$*" >> npm-calls
fi`;
const LAUNCHER_STOPPING_SERVER = `
  require("node:net")
    .createServer(() => process.kill(process.ppid, "SIGTERM"))
    .listen(process.env.PORT, process.env.HOSTNAME);
`;

const terminalTalkingTo = (port) => `
  process.stdout.isTTY = true;
  process.stdin.isTTY = true;
  process.stdin.setRawMode = () => {};
  require("./package/src/cli/api/client").configure({ host: "127.0.0.1", port: ${port} });
`;

async function unusedPort() {
  const server = net.createServer().listen(0, "127.0.0.1");
  await once(server, "listening");
  const { port } = server.address();
  server.close();
  await once(server, "close");
  return port;
}

describe("the packed launcher", () => {
  let dir;

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "regent-cli-package-test-"));
    fs.symlinkSync(NODE_MODULES, path.join(dir, "node_modules"), "junction");
  });

  afterEach(() => {
    fs.rmSync(dir, { recursive: true, force: true });
  });

  function packLauncherBuiltFrom(releaseVersion) {
    const built = path.join(dir, "built");
    for (const name of fs.readdirSync(CLI_DIR)) {
      if (NOT_IN_A_CHECKOUT.has(name)) continue;
      fs.cpSync(path.join(CLI_DIR, name), path.join(built, name), { recursive: true });
    }
    fs.mkdirSync(path.join(built, "app"));
    fs.writeFileSync(path.join(built, "app/custom-server.js"), "");
    writeBundledVersion(path.join(built, "app"), releaseVersion);
    packCli(built, dir);
    return fs.readdirSync(dir).filter((name) => name.endsWith(".tgz"));
  }

  function isolatedEnv() {
    return { HOME: dir, USERPROFILE: dir, APPDATA: dir, DATA_DIR: dir, PATH: "" };
  }

  function unpack(tarball) {
    execFileSync("tar", ["-xzf", tarball], { cwd: dir });
  }

  function runLauncher(nodeArgs, launcherArgs, input = "") {
    return execFileSync(
      process.execPath,
      [...nodeArgs, path.join(dir, "package/cli.js"), ...launcherArgs],
      { encoding: "utf8", env: isolatedEnv(), input, timeout: LAUNCHER_TIMEOUT_MS },
    );
  }

  function versionPrinted() {
    return runLauncher([], ["--version"]);
  }

  async function startInTerminal(server, launcherArgs, input) {
    const port = await unusedPort();
    fs.writeFileSync(path.join(dir, "package/app/custom-server.js"), server);
    const terminal = path.join(dir, "terminal.cjs");
    fs.writeFileSync(terminal, terminalTalkingTo(port));
    return runLauncher(
      ["--require", terminal],
      ["--host", "127.0.0.1", "--port", String(port), ...launcherArgs],
      input,
    );
  }

  it.each([
    {
      built: "from a release tag, without git or the repo",
      releaseVersion: "102.12.0",
      tarball: "regent-102.12.0.tgz",
      printed: "102.12.0\n",
      withName: "regent v102.12.0",
      menuTitle: "Choose Interface (v102.12.0)",
    },
    {
      built: "without a release tag",
      releaseVersion: null,
      tarball: "regent-0.0.0-development.tgz",
      printed: "development build\n",
      withName: "regent (development build)",
      menuTitle: "Choose Interface (development build)",
    },
  ])(
    "names its version everywhere when built $built",
    async ({ releaseVersion, tarball, printed, withName, menuTitle }) => {
      expect(packLauncherBuiltFrom(releaseVersion)).toEqual([tarball]);
      unpack(tarball);
      expect(versionPrinted()).toBe(printed);

      const withMenu = await startInTerminal(ANSWERING_SERVER, [], LAST_MENU_ITEM);
      expect(withMenu).toContain(`Starting ${withName}...`);
      expect(withMenu).toContain(menuTitle);

      const inTray = await startInTerminal(LAUNCHER_STOPPING_SERVER, ["--tray"]);
      expect(inTray).toContain(`🚀 ${withName}\n`);
    },
  );
});

describe("publishing the launcher", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  function checkoutWithRecordingNpm() {
    const { cwd, git, write, executable, commitAll } = createScratchRepo();
    write("cli/package.json", JSON.stringify({ name: "regent", files: [] }));
    write("cli/.npmignore", "");
    executable("bin/npm", RECORDING_NPM);
    commitAll("first");
    vi.stubEnv("PATH", [path.join(cwd, "bin"), process.env.PATH].join(path.delimiter));
    const npmCalls = () => {
      const log = path.join(cwd, "cli/npm-calls");
      return fs.existsSync(log) ? fs.readFileSync(log, "utf8").trim().split("\n") : [];
    };
    return { cwd, git, npmCalls };
  }

  it("builds, then publishes under the checkout's release version", () => {
    const { cwd, git, npmCalls } = checkoutWithRecordingNpm();
    git("tag", "v102.12.0");
    buildAndPublishCli(cwd);
    expect(npmCalls()).toEqual(["run build", "publish 102.12.0"]);
  });

  it("stops before the build without a release tag", () => {
    const { cwd, npmCalls } = checkoutWithRecordingNpm();
    expect(() => buildAndPublishCli(cwd)).toThrow("this checkout has no release tag");
    expect(npmCalls()).toEqual([]);
  });
});
