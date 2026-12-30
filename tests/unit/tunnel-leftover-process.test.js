import { execFile, spawn } from "node:child_process";
import { once } from "node:events";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vite-plus/test";
import cloudflaredProcess from "../../cli/src/cli/utils/cloudflaredProcess.js";
import launcherProcess from "../../cli/src/cli/utils/launcherProcess.js";
import { createTempDataDir } from "./helpers/libSharedDb.js";

const REPO_DIR = path.resolve(import.meta.dirname, "../..");
const BINARY_NAME = process.platform === "win32" ? "cloudflared.exe" : "cloudflared";
const ECHO = "process.stdin.pipe(process.stdout)";
const STOPPING_SERVER = `
  const { PID_AT_QUIT, PID_FILE, PORT, HOSTNAME } = process.env;
  require("node:net")
    .createServer(() => {
      if (PID_AT_QUIT) require("node:fs").writeFileSync(PID_FILE, PID_AT_QUIT);
      process.kill(process.ppid, "SIGTERM");
    })
    .listen(PORT, HOSTNAME);
`;

let programs;
let dataDir;
let started;

beforeAll(() => {
  programs = fs.mkdtempSync(path.join(os.tmpdir(), "regent-cloudflared-"));
  fs.copyFileSync(
    process.execPath,
    path.join(programs, BINARY_NAME),
    fs.constants.COPYFILE_FICLONE,
  );
});

afterAll(() => fs.rmSync(programs, { recursive: true, force: true }));

beforeEach(() => {
  dataDir = createTempDataDir("regent-Jürgen's data-");
  started = [];
  fs.mkdirSync(path.join(dataDir.tempDir, "bin"));
  fs.mkdirSync(path.join(dataDir.tempDir, "tunnel"));
  fs.linkSync(path.join(programs, BINARY_NAME), installedBinary());
  vi.resetModules();
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.doUnmock("@/lib/localDb");
  for (const child of started) child.kill("SIGKILL");
  vi.unstubAllEnvs();
  dataDir.restore();
});

const installedBinary = () => path.join(dataDir.tempDir, "bin", BINARY_NAME);
const pidFile = () => path.join(dataDir.tempDir, "tunnel", "cloudflared.pid");
const storePid = ({ pid }) => fs.writeFileSync(pidFile(), String(pid));

async function start(binary) {
  const child = spawn(binary, ["-e", ECHO], { stdio: ["pipe", "pipe", "ignore"] });
  child.stdin.on("error", () => {});
  started.push(child);
  expect(await survived(child), "the process survived its own start").toBe(true);
  return child;
}

const startLeftoverTunnel = () => start(installedBinary());

function downloadBinaryAgain() {
  fs.unlinkSync(installedBinary());
  fs.writeFileSync(installedBinary(), "newer download");
}

const strangers = [
  ["another program", () => start(process.execPath)],
  ["a cloudflared installed elsewhere", () => start(path.join(programs, BINARY_NAME))],
];

async function survived(child) {
  if (child.exitCode !== null || child.signalCode !== null) return false;
  const answered = once(child.stdout, "data").then(() => true);
  const exited = once(child, "exit").then(() => false);
  child.stdin.write("still there?");
  return Promise.race([answered, exited]);
}

async function loadManagerWithTunnelOn() {
  const settings = { tunnelEnabled: true };
  vi.doMock("@/lib/localDb", () => ({
    getSettings: async () => settings,
    updateSettings: async (changes) => Object.assign(settings, changes),
  }));
  const manager = await import("../../src/lib/tunnel/cloudflare/manager.js");
  return { settings, ...manager };
}

function denyStopping({ pid }) {
  const kill = process.kill.bind(process);
  vi.spyOn(process, "kill").mockImplementation((target, signal) => {
    if (target !== pid || signal === 0) return kill(target, signal);
    throw Object.assign(new Error("kill EPERM"), { code: "EPERM" });
  });
}

describe("the server after a crash left a cloudflared process id behind", () => {
  const loadTunnel = () => import("../../src/lib/tunnel/cloudflare/cloudflared.js");

  it.each(strangers)("neither trusts nor stops %s that now has the id", async (_, startOne) => {
    const stranger = await startOne();
    storePid(stranger);
    const { isCloudflaredRunning, killCloudflared } = await loadTunnel();

    expect(isCloudflaredRunning()).toBe(false);
    killCloudflared();
    expect(await survived(stranger)).toBe(true);
  });

  it("recognises and stops its own cloudflared", async () => {
    const tunnel = await startLeftoverTunnel();
    storePid(tunnel);
    const { isCloudflaredRunning, killCloudflared } = await loadTunnel();

    expect(isCloudflaredRunning()).toBe(true);
    killCloudflared();
    expect(await survived(tunnel)).toBe(false);
    expect(isCloudflaredRunning()).toBe(false);
  });

  it("recognises its own cloudflared after the binary was downloaded again", async () => {
    const tunnel = await startLeftoverTunnel();
    storePid(tunnel);
    downloadBinaryAgain();
    const { isCloudflaredRunning } = await loadTunnel();

    expect(isCloudflaredRunning()).toBe(true);
  });

  it("keeps the tunnel on when it isn't allowed to stop its cloudflared", async () => {
    const tunnel = await startLeftoverTunnel();
    storePid(tunnel);
    const { settings, disableTunnel, getTunnelStatus } = await loadManagerWithTunnelOn();
    denyStopping(tunnel);

    await expect(disableTunnel()).rejects.toThrow("may still be running");
    expect(await getTunnelStatus()).toMatchObject({ enabled: true, running: true });
    expect(settings.tunnelEnabled).toBe(true);
  });
});

describe("the stored id once the launcher has checked it", () => {
  it("is gone after stopping a cloudflared whose binary was downloaded again", async () => {
    const tunnel = await startLeftoverTunnel();
    storePid(tunnel);
    downloadBinaryAgain();
    cloudflaredProcess.killLeftoverCloudflared(dataDir.tempDir);

    expect(await survived(tunnel)).toBe(false);
    expect(fs.existsSync(pidFile())).toBe(false);
  });

  it("stays when nothing was stopped, so the next start checks again", () => {
    storePid(process);
    cloudflaredProcess.killLeftoverCloudflared(dataDir.tempDir);

    expect(fs.existsSync(pidFile())).toBe(true);
  });
});

describe("the launcher with a stored cloudflared process id", () => {
  let launcherDir;

  beforeEach(() => {
    launcherDir = path.join(dataDir.tempDir, "launcher");
    for (const part of ["cli.js", "package.json", "src", "hooks"]) {
      fs.cpSync(path.join(REPO_DIR, "cli", part), path.join(launcherDir, part), {
        recursive: true,
      });
    }
    fs.symlinkSync(
      path.join(REPO_DIR, "node_modules"),
      path.join(launcherDir, "node_modules"),
      "junction",
    );
    fs.mkdirSync(path.join(launcherDir, "app"));
    fs.writeFileSync(path.join(launcherDir, "app/custom-server.js"), STOPPING_SERVER);
  });

  async function unusedPort() {
    const server = net.createServer().listen(0, "127.0.0.1");
    await once(server, "listening");
    const { port } = server.address();
    server.close();
    await once(server, "close");
    return port;
  }

  async function startAndQuitLauncher(env = {}) {
    const home = dataDir.tempDir;
    await promisify(execFile)(
      process.execPath,
      [
        path.join(launcherDir, "cli.js"),
        "--tray",
        "--host",
        "127.0.0.1",
        "--port",
        String(await unusedPort()),
      ],
      {
        env: {
          HOME: home,
          USERPROFILE: home,
          APPDATA: home,
          DATA_DIR: home,
          PATH: "",
          PID_FILE: pidFile(),
          ...env,
        },
        timeout: 10_000,
      },
    );
  }

  const moments = [
    [
      "starting",
      (child) => {
        storePid(child);
        return startAndQuitLauncher();
      },
    ],
    ["quitting", (child) => startAndQuitLauncher({ PID_AT_QUIT: String(child.pid) })],
  ];

  it.each(moments)("leaves another process with that id alone when %s", async (_, runWith) => {
    const stranger = await start(process.execPath);
    await runWith(stranger);
    expect(await survived(stranger)).toBe(true);
  });

  it.each(moments)("stops a leftover cloudflared when %s", async (_, runWith) => {
    const tunnel = await startLeftoverTunnel();
    await runWith(tunnel);
    expect(await survived(tunnel)).toBe(false);
    expect(fs.existsSync(pidFile())).toBe(false);
  });
});

describe.skipIf(process.platform === "win32")("a Linux process whose executable is hidden", () => {
  const platform = Object.getOwnPropertyDescriptor(process, "platform");

  afterEach(() => Object.defineProperty(process, "platform", platform));

  function hideExecutable({ pid }, commandLine) {
    const { readlinkSync, readFileSync } = fs;
    Object.defineProperty(process, "platform", { ...platform, value: "linux" });
    vi.spyOn(fs, "readlinkSync").mockImplementation((file, ...rest) => {
      if (file !== `/proc/${pid}/exe`) return readlinkSync(file, ...rest);
      throw Object.assign(new Error("permission denied"), { code: "EACCES" });
    });
    vi.spyOn(fs, "readFileSync").mockImplementation((file, ...rest) =>
      file === `/proc/${pid}/cmdline` ? commandLine : readFileSync(file, ...rest),
    );
  }

  it("is stopped when it is the previous Regent, so the next one can start", async () => {
    const previous = await start(process.execPath);
    hideExecutable(previous, `${process.execPath}\0cli.js\0`);

    launcherProcess.stopRecordedInstance({
      cliPid: previous.pid,
      serverPid: null,
      exe: path.basename(process.execPath),
    });
    expect(await survived(previous)).toBe(false);
  });

  it.each([
    ["the installed binary", () => `${installedBinary()}\0tunnel\0`, "cloudflared"],
    ["another program", () => "/usr/sbin/nginx\0-g\0", "not-cloudflared"],
    ["a cloudflared started by name", () => "cloudflared\0tunnel\0", "not-cloudflared"],
    ["a process without a command line", () => "", "not-cloudflared"],
    [
      "a program in a folder closed to Regent",
      () => {
        const closed = path.join(dataDir.tempDir, "closed");
        fs.mkdirSync(closed, { mode: 0o444 });
        return `${closed}/cloudflared\0`;
      },
      "not-cloudflared",
    ],
  ])("identifies %s", (_, commandLine, identity) => {
    hideExecutable(process, commandLine());
    expect(cloudflaredProcess.identifyCloudflared(process.pid, dataDir.tempDir)).toBe(identity);
  });
});

describe.skipIf(process.platform === "win32")("the lookup through PowerShell on Windows", () => {
  function stubPowerShell(script) {
    const dir = path.join(dataDir.tempDir, "path");
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, "powershell"), `#!/bin/sh\n${script}\n`, { mode: 0o755 });
    vi.stubEnv("PATH", [dir, process.env.PATH].join(path.delimiter));
  }

  const powerShellAnswers = (exe) => stubPowerShell(`printf '%s\\r\\n' "${exe}"`);
  const windowsBinary = () => path.join(dataDir.tempDir, "bin/cloudflared.exe");
  const platform = Object.getOwnPropertyDescriptor(process, "platform");

  beforeEach(() => {
    fs.linkSync(path.join(programs, BINARY_NAME), windowsBinary());
    fs.writeFileSync(path.join(dataDir.tempDir, "other.exe"), "");
  });

  afterEach(() => {
    Object.defineProperty(process, "platform", platform);
    vi.useRealTimers();
  });

  const identifyOnWindows = (options) =>
    cloudflaredProcess.identifyCloudflared(process.pid, dataDir.tempDir, {
      platform: "win32",
      ...options,
    });

  it.each([
    ["the installed binary", "$DATA_DIR/bin/cloudflared.exe", "cloudflared"],
    ["another binary", "$DATA_DIR/other.exe", "not-cloudflared"],
    ["another program whose path is hidden", "svchost.exe", "not-cloudflared"],
    ["a cloudflared whose path is hidden", "cloudflared.exe", "unknown"],
  ])("identifies %s", (_, exe, identity) => {
    powerShellAnswers(exe);
    expect(identifyOnWindows()).toBe(identity);
  });

  it("gives up on a lookup that hangs, even one that ignores a polite stop", () => {
    stubPowerShell("trap '' TERM\nwhile :; do :; done");
    expect(identifyOnWindows({ timeoutMs: 100 })).toBe("unknown");
  });

  it("keeps the tunnel on until a lookup that was cut off works again", async () => {
    const { settings, disableTunnel, isTunnelManuallyDisabled } = await loadManagerWithTunnelOn();
    const tunnel = await start(windowsBinary());
    storePid(tunnel);
    Object.defineProperty(process, "platform", { ...platform, value: "win32" });

    stubPowerShell("kill -KILL $$");
    await expect(disableTunnel()).rejects.toThrow("may still be running");
    expect(await survived(tunnel)).toBe(true);
    expect(fs.readFileSync(pidFile(), "utf8")).toBe(String(tunnel.pid));
    expect(settings.tunnelEnabled).toBe(true);
    expect(isTunnelManuallyDisabled()).toBe(false);

    powerShellAnswers(windowsBinary());
    await expect(disableTunnel()).resolves.toEqual({ success: true });
    expect(isTunnelManuallyDisabled()).toBe(true);
    expect(await survived(tunnel)).toBe(false);
    expect(fs.existsSync(pidFile())).toBe(false);
    expect(settings.tunnelEnabled).toBe(false);
  });

  it("asks PowerShell about the same process again only after 30 seconds", async () => {
    const { isCloudflaredRunning } = await import("../../src/lib/tunnel/cloudflare/cloudflared.js");
    storePid(process);
    Object.defineProperty(process, "platform", { ...platform, value: "win32" });
    vi.useFakeTimers({ toFake: ["performance"] });

    powerShellAnswers(windowsBinary());
    expect(isCloudflaredRunning()).toBe(true);
    powerShellAnswers("other.exe");
    vi.advanceTimersByTime(29_999);
    expect(isCloudflaredRunning()).toBe(true);
    vi.advanceTimersByTime(1);
    expect(isCloudflaredRunning()).toBe(false);
  });

  it("asks PowerShell again 5 seconds after a lookup that was cut off", async () => {
    const { isCloudflaredRunning } = await import("../../src/lib/tunnel/cloudflare/cloudflared.js");
    storePid(process);
    Object.defineProperty(process, "platform", { ...platform, value: "win32" });
    vi.useFakeTimers({ toFake: ["performance"] });

    stubPowerShell("kill -KILL $$");
    expect(isCloudflaredRunning()).toBe(false);
    powerShellAnswers(windowsBinary());
    vi.advanceTimersByTime(5_000);
    expect(isCloudflaredRunning()).toBe(true);
  });
});
