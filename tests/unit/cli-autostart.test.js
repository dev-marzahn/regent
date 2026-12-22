import fs from "node:fs";
import Module, { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { PassThrough } from "node:stream";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

const require = createRequire(import.meta.url);
const CLI_DIR = path.resolve(import.meta.dirname, "../../cli");
const CLI_PATH = path.join(CLI_DIR, "cli.js");
const AUTOSTART_PATH = path.join(CLI_DIR, "src/cli/tray/autostart.js");
const HIDE_TO_TRAY = 2;
const TRAY_AUTOSTART_ITEM = 2;

const ENTRY_PATHS = {
  darwin: "Library/LaunchAgents/com.regent.autostart.plist",
  linux: ".config/autostart/regent.desktop",
  win32: "Microsoft/Windows/Start Menu/Programs/Startup/regent.vbs",
};

const nodePath = process.execPath;

const ENTRY_COMMANDS = {
  darwin: (host, port) =>
    [nodePath, CLI_PATH, "--tray", "--skip-update", "--host", host, "--port", port]
      .map((argument) => `        <string>${argument}</string>\n`)
      .join(""),
  linux: (host, port) =>
    `Exec="${nodePath}" "${CLI_PATH}" "--tray" "--skip-update" "--host" "${host}" "--port" "${port}"\n`,
  win32: (host, port) =>
    `WshShell.Run """${nodePath}"" ""${CLI_PATH}"" ""--tray"" ""--skip-update"" ""--host"" ""${host}"" ""--port"" ""${port}""", 0, False\n`,
};

const PLATFORMS = Object.keys(ENTRY_PATHS);

let home;
let childProcess;
let clickTrayItem;
let trayActions;
let menuChoices;

class FakeSysTray {
  onClick(handler) {
    clickTrayItem = (index) => handler({ seq_id: index });
  }
  sendAction(action) {
    trayActions.push(action.item.title);
  }
  ready() {
    return Promise.resolve();
  }
  kill() {}
}

function fakeWindowsTrayPipes() {
  const stdout = new PassThrough();
  clickTrayItem = (index) => stdout.write(`${JSON.stringify({ type: "click", index })}\n`);
  const write = (line) => {
    const command = JSON.parse(line);
    if (command.action === "update-item") trayActions.push(command.title);
  };
  return { stdout, stdin: { writable: true, write } };
}

function forgetCliModules() {
  for (const file of Object.keys(require.cache)) {
    if (file.startsWith(CLI_DIR)) delete require.cache[file];
  }
}

function setPlatform(value) {
  vi.spyOn(process, "platform", "get").mockReturnValue(value);
}

function readEntry(platform) {
  return fs.readFileSync(path.join(home, ENTRY_PATHS[platform]), "utf8");
}

function startCli(platform, argv) {
  setPlatform(platform);
  vi.spyOn(process, "argv", "get").mockReturnValue([nodePath, CLI_PATH, ...argv]);
  require(CLI_PATH);
}

beforeEach(() => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), "regent-autostart-"));
  fs.mkdirSync(path.join(home, path.dirname(ENTRY_PATHS.win32)), { recursive: true });
  for (const name of ["HOME", "USERPROFILE", "APPDATA", "DATA_DIR"]) vi.stubEnv(name, home);
  vi.stubEnv("DISPLAY", ":0");

  clickTrayItem = null;
  trayActions = [];
  menuChoices = [];
  childProcess = {
    exec: vi.fn(),
    execFileSync: vi.fn(() => ""),
    execSync: vi.fn((command) => {
      if (command.startsWith("launchctl list")) throw new Error("not loaded");
      return "";
    }),
    spawn: vi.fn((file) => {
      const child = { on: vi.fn(), unref: vi.fn(), kill: vi.fn(), stderr: { on: vi.fn() } };
      return file === "powershell.exe" ? { ...child, ...fakeWindowsTrayPipes() } : child;
    }),
  };

  const cliFs = {
    ...fs,
    existsSync: (file) => file.startsWith(path.join(CLI_DIR, "app")) || fs.existsSync(file),
  };
  const fakes = {
    child_process: childProcess,
    systray2: { default: FakeSysTray },
    net: {
      connect: (_address, onConnect) => {
        setImmediate(onConnect);
        return { on: vi.fn(), destroy: vi.fn() };
      },
    },
    "./hooks/sqliteRuntime": { ensureSqliteRuntime: vi.fn(), buildEnvWithRuntime: (env) => env },
    "./hooks/trayRuntime": { ensureTrayRuntime: vi.fn() },
    "../../../hooks/sqliteRuntime": { getRuntimeNodeModules: () => path.join(home, "runtime") },
    "./src/cli/utils/launcherProcess": {
      getPidFilePath: (dir) => path.join(dir, "launcher.pid"),
      writePidRecord: vi.fn(),
      removePidRecordIfOwner: vi.fn(),
      killCloudflaredForPort: vi.fn(),
      killAppProcesses: vi.fn(),
      killPortListener: vi.fn(),
      stopPreviousInstance: () => Promise.resolve(),
      trayStatusCallbacks: () => ({}),
    },
    "./src/cli/utils/input": {
      selectMenu: () =>
        menuChoices.length > 0 ? Promise.resolve(menuChoices.shift()) : new Promise(() => {}),
    },
    "./src/cli/utils/display": { clearScreen: vi.fn() },
    "./src/cli/utils/endpoint": {
      getEndpoint: () => Promise.resolve({ endpoint: "", tunnelEnabled: false }),
    },
  };
  const load = Module._load;
  vi.spyOn(Module, "_load").mockImplementation(function (request, parent, isMain) {
    if (parent?.filename?.startsWith(CLI_DIR)) {
      if (parent.filename === CLI_PATH && request === "fs") return cliFs;
      if (Object.hasOwn(fakes, request)) return fakes[request];
    }
    return load.call(this, request, parent, isMain);
  });

  forgetCliModules();
  vi.spyOn(process, "on").mockReturnValue(process);
  vi.spyOn(process, "removeAllListeners").mockReturnValue(process);
  vi.spyOn(process, "exit").mockReturnValue(undefined);
  vi.spyOn(process, "kill").mockReturnValue(true);
  vi.spyOn(console, "log").mockReturnValue(undefined);
  vi.spyOn(console, "error").mockReturnValue(undefined);
});

afterEach(() => {
  forgetCliModules();
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  fs.rmSync(home, { recursive: true, force: true });
});

const SERVERS = [
  { argv: ["--host", "127.0.0.1", "--port", "8080"], host: "127.0.0.1", port: "8080" },
  { argv: [], host: "0.0.0.0", port: "20128" },
];
const PLATFORM_SERVERS = PLATFORMS.flatMap((platform) =>
  SERVERS.map((server) => ({ platform, ...server })),
);

describe("Hide to Tray", () => {
  it.each(PLATFORM_SERVERS)(
    "on $platform writes an auto-start entry for $host:$port",
    async ({ platform, argv, host, port }) => {
      menuChoices = [HIDE_TO_TRAY];
      startCli(platform, argv);

      await vi.waitFor(() =>
        expect(readEntry(platform)).toContain(ENTRY_COMMANDS[platform](host, port)),
      );
    },
  );

  it.each(PLATFORM_SERVERS.filter(({ platform }) => platform !== "darwin"))(
    "on $platform restarts the server in the background on $host:$port",
    async ({ platform, argv, host, port }) => {
      menuChoices = [HIDE_TO_TRAY];
      startCli(platform, argv);

      await vi.waitFor(() => expect(process.exit).toHaveBeenCalledWith(0));
      const backgroundArgv = childProcess.spawn.mock.calls
        .map(([, spawnedArgv]) => spawnedArgv)
        .find((spawnedArgv) => spawnedArgv[0] === CLI_PATH);
      expect(backgroundArgv).toEqual([
        CLI_PATH,
        "--tray",
        "--skip-update",
        "--host",
        host,
        "--port",
        port,
      ]);

      childProcess.spawn.mockClear();
      forgetCliModules();
      startCli(platform, backgroundArgv.slice(1));
      await vi.waitFor(() => expect(childProcess.spawn).toHaveBeenCalled());
      expect(childProcess.spawn.mock.calls[0][2].env).toMatchObject({ HOSTNAME: host, PORT: port });
    },
  );

  it("on macOS has the loopback host in the entry before launchd starts it", async () => {
    let loadedEntry;
    childProcess.execSync.mockImplementation((command) => {
      if (command.startsWith("launchctl list")) throw new Error("not loaded");
      if (command.startsWith("launchctl load")) loadedEntry = readEntry("darwin");
      return "";
    });
    menuChoices = [HIDE_TO_TRAY];
    startCli("darwin", ["--host", "127.0.0.1"]);

    await vi.waitFor(() =>
      expect(loadedEntry).toContain(ENTRY_COMMANDS.darwin("127.0.0.1", "20128")),
    );
  });
});

describe("the tray menu's auto-start item", () => {
  it.each(PLATFORMS)("on %s writes an entry for the running server", async (platform) => {
    startCli(platform, ["--tray", "--host", "127.0.0.1", "--port", "8080"]);
    await vi.waitFor(() => expect(clickTrayItem).not.toBeNull());
    clickTrayItem(TRAY_AUTOSTART_ITEM);

    await vi.waitFor(() => expect(trayActions).toEqual(["✓ Auto-start Enabled"]));
    expect(readEntry(platform)).toContain(ENTRY_COMMANDS[platform]("127.0.0.1", "8080"));
  });

  it.each(["linux", "win32"])(
    "on %s turns auto-start off again on a second click",
    async (platform) => {
      startCli(platform, ["--tray"]);
      await vi.waitFor(() => expect(clickTrayItem).not.toBeNull());
      clickTrayItem(TRAY_AUTOSTART_ITEM);
      await vi.waitFor(() => expect(trayActions).toEqual(["✓ Auto-start Enabled"]));
      clickTrayItem(TRAY_AUTOSTART_ITEM);

      await vi.waitFor(() =>
        expect(trayActions).toEqual(["✓ Auto-start Enabled", "Enable Auto-start"]),
      );
      expect(fs.existsSync(path.join(home, ENTRY_PATHS[platform]))).toBe(false);
    },
  );

  it("stays off when the entry is refused", async () => {
    startCli("linux", ["--tray", "--host", "a\nHidden=true"]);
    await vi.waitFor(() => expect(clickTrayItem).not.toBeNull());
    clickTrayItem(TRAY_AUTOSTART_ITEM);

    expect(trayActions).toEqual(["Enable Auto-start"]);
  });
});

describe("a host or path with special characters", () => {
  const HOST = 'a "b" & <c> $d `e` %f\\';

  function enableFor(platform, { host = HOST, folder = "R & D <1> 50% it's" } = {}) {
    setPlatform(platform);
    const cliPath = path.join(home, folder, "cli.js");
    fs.mkdirSync(path.dirname(cliPath));
    fs.writeFileSync(cliPath, "");
    return require(AUTOSTART_PATH).enableAutoStart({ cliPath, host, port: 8080 });
  }

  it("stays one argument in the launchd entry", () => {
    expect(enableFor("darwin")).toBe(true);
    const entry = readEntry("darwin");
    expect(entry).toContain(`<string>${home}/R &amp; D &lt;1&gt; 50% it's/cli.js</string>`);
    expect(entry).toContain('<string>a "b" &amp; &lt;c&gt; $d `e` %f\\</string>');
  });

  it("stays one argument in the desktop entry", () => {
    expect(enableFor("linux")).toBe(true);
    const entry = readEntry("linux");
    expect(entry).toContain(` "${home}/R & D <1> 50%% it's/cli.js" `);
    expect(entry).toContain(
      String.raw` "--host" "a \\"b\\" & <c> \\$d \\${"`"}e\\${"`"} %%f\\\\" "--port" `,
    );
  });

  it("stays one argument in the Windows script", () => {
    expect(enableFor("win32", { folder: "R & D it's" })).toBe(true);
    const entry = readEntry("win32");
    expect(entry).toContain(` ""${home}/R & D it's/cli.js"" `);
    expect(entry).toContain(
      String.raw` ""--host"" ""a \""b\"" & <c> $d ${"`"}e${"`"} %f\\"" ""--port"" `,
    );
  });

  it("is refused on Windows when it would expand as a variable", () => {
    expect(enableFor("win32", { host: "%USERNAME%", folder: "app" })).toBe(false);
    expect(fs.existsSync(path.join(home, ENTRY_PATHS.win32))).toBe(false);
    expect(console.error).toHaveBeenCalledWith(expect.stringContaining("%USERNAME%"));
  });

  it.each(PLATFORMS)("is refused on %s when it holds a line break", (platform) => {
    expect(enableFor(platform, { host: "a\nb", folder: "app" })).toBe(false);
    expect(fs.existsSync(path.join(home, ENTRY_PATHS[platform]))).toBe(false);
    expect(console.error).toHaveBeenCalledWith(
      expect.stringContaining('"a\\nb" contains a control character'),
    );
  });

  describe.each(PLATFORMS)("with earlier entries on %s", (platform) => {
    const currentPath = () => path.join(home, ENTRY_PATHS[platform]);
    const legacyPath = () => path.join(home, ENTRY_PATHS[platform].replace("regent", "9router"));

    beforeEach(() => {
      fs.mkdirSync(path.dirname(currentPath()), { recursive: true });
      fs.writeFileSync(currentPath(), "earlier");
      fs.writeFileSync(legacyPath(), "legacy");
    });

    it("leaves them alone when it is refused", () => {
      expect(enableFor(platform, { host: "a\nb", folder: "app" })).toBe(false);
      expect(fs.readFileSync(currentPath(), "utf8")).toBe("earlier");
      expect(fs.readFileSync(legacyPath(), "utf8")).toBe("legacy");
      expect(console.error).toHaveBeenCalledWith(
        expect.stringContaining("any existing entry was left as it was"),
      );
    });

    it("replaces them when it is accepted", () => {
      expect(enableFor(platform, { host: "127.0.0.1", folder: "app" })).toBe(true);
      expect(readEntry(platform)).toContain("127.0.0.1");
      expect(fs.existsSync(legacyPath())).toBe(false);
    });
  });
});
