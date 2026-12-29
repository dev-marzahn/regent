import {
  existsSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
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

const stubs = vi.hoisted(() => ({ bin: "" }));

vi.mock("child_process", async (importActual) => {
  const actual = await importActual();
  const inStubBin = (command) =>
    command.startsWith(stubs.bin) ? command : join(stubs.bin, basename(command));
  const redirected =
    (run) =>
    (command, ...rest) =>
      run(inStubBin(command), ...rest);
  return {
    ...actual,
    execFile: redirected(actual.execFile),
    execFileSync: redirected(actual.execFileSync),
    execSync: redirected(actual.execSync),
    spawn: redirected(actual.spawn),
  };
});

import * as extrasRoute from "@/app/api/headroom/extras/route.js";
import * as restartRoute from "@/app/api/headroom/restart/route.js";
import * as startRoute from "@/app/api/headroom/start/route.js";
import * as statusRoute from "@/app/api/headroom/status/route.js";
import { updateSettings } from "@/lib/db/index.js";

const routes = {
  "/api/headroom/extras": extrasRoute,
  "/api/headroom/restart": restartRoute,
  "/api/headroom/start": startRoute,
  "/api/headroom/status": statusRoute,
  "/health": { GET: () => new Response("ok") },
  "/another-request": { GET: () => new Response("ok") },
};

let server;
let origin;

async function answer(req, res) {
  const { pathname } = new URL(req.url, origin);
  const handler = routes[pathname]?.[req.method];
  if (!handler) return res.writeHead(404).end();
  const body = req.method === "GET" ? undefined : req;
  const request = new Request(`${origin}${req.url}`, { method: req.method, body, duplex: "half" });
  const response = await handler(request);
  res.writeHead(response.status).end(await response.text());
}

async function call(method, path, body) {
  const init = { method, body: JSON.stringify(body) };
  const response = await fetch(`${origin}${path}`, init);
  return { status: response.status, body: await response.json() };
}

const stubFile = (name) => join(stubs.bin, name);

function stubCommand(name, script) {
  writeFileSync(stubFile(name), `#!/bin/sh\ncd "${stubs.bin}"\n${script}\n`, { mode: 0o755 });
}

const HOLD_UNTIL_RELEASED = `
touch holding
i=0
while [ ! -e released ] && [ ! -e gave-up ]; do
  i=$((i + 1))
  [ $i -lt 40 ] || touch gave-up
  sleep 0.05
done`;

const untilHolding = () =>
  vi.waitFor(() => expect(existsSync(stubFile("holding"))).toBe(true), {
    timeout: 10_000,
    interval: 10,
  });
const release = () => writeFileSync(stubFile("released"), "");

function stubPython({ packages, pipExitCode = 0, beforeAnswer = "" }) {
  writeFileSync(stubFile("packages.json"), JSON.stringify(packages));
  stubCommand(
    "python3",
    `${beforeAnswer}
case "$*" in
  --version) echo "Python 3.13.0" ;;
  "-m pip show headroom-ai") grep -q headroom-ai packages.json ;;
  "-m pip list "*) cat packages.json ;;
  *) echo "$*"; exit ${pipExitCode} ;;
esac`,
  );
}

function stubHeadroom({ beforeFound = "", proxy = "exit 1" } = {}) {
  stubCommand("headroom", proxy);
  stubCommand("which", `${beforeFound}\necho "${stubFile("headroom")}"`);
}

const HEADROOM_WITH_CODE = [
  { name: "headroom-ai", version: "0.26.0" },
  { name: "tree-sitter", version: "0.25.0" },
];

beforeAll(async () => {
  server = createServer((req, res) => {
    answer(req, res).catch((error) => res.destroy(error));
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  origin = `http://127.0.0.1:${server.address().port}`;
});

afterAll(() => new Promise((resolve) => server.close(resolve)));

beforeEach(async () => {
  stubs.bin = realpathSync(mkdtempSync(join(tmpdir(), "headroom-routes-")));
  await updateSettings({ headroomUrl: `${origin}/stopped` });
});

afterEach(() => rmSync(stubs.bin, { recursive: true, force: true }));

describe("another request is answered while Headroom is looked for", () => {
  it.each([
    ["GET", "/api/headroom/status"],
    ["GET", "/api/headroom/extras"],
    ["POST", "/api/headroom/extras", { extras: ["code"] }],
    ["DELETE", "/api/headroom/extras", { extras: ["code"] }],
  ])("%s %s with a slow Python", async (method, path, body) => {
    stubHeadroom();
    stubPython({ packages: HEADROOM_WITH_CODE, beforeAnswer: HOLD_UNTIL_RELEASED });

    const search = call(method, path, body);
    await untilHolding();
    await fetch(`${origin}/another-request`);
    const pythonGaveUp = existsSync(stubFile("gave-up"));
    release();

    expect((await search).status).toBe(200);
    expect(pythonGaveUp).toBe(false);
  });

  it.each(["/api/headroom/start", "/api/headroom/restart"])(
    "POST %s with a slow search for the command",
    async (path) => {
      stubHeadroom({ beforeFound: HOLD_UNTIL_RELEASED });

      const search = call("POST", path);
      await untilHolding();
      await fetch(`${origin}/another-request`);
      const searchGaveUp = existsSync(stubFile("gave-up"));
      release();

      expect((await search).body.code).toBe("EARLY_EXIT");
      expect(searchGaveUp).toBe(false);
    },
  );
});

describe("GET /api/headroom/status", () => {
  const missing = {
    installed: false,
    path: null,
    running: false,
    python: null,
    localUrl: true,
    canStart: false,
    version: null,
    extras: { code: false, ml: false },
    managedPid: null,
  };
  const installed = () => ({
    ...missing,
    installed: true,
    path: stubFile("headroom"),
    python: stubFile("python3"),
    canStart: true,
    version: "0.26.0",
    extras: { code: true, ml: false },
  });

  it("reports Headroom missing", async () => {
    expect(await call("GET", "/api/headroom/status")).toEqual({
      status: 200,
      body: { ...missing, url: `${origin}/stopped` },
    });
  });

  it("reports Headroom installed", async () => {
    stubHeadroom();
    stubPython({ packages: HEADROOM_WITH_CODE });

    expect(await call("GET", "/api/headroom/status")).toEqual({
      status: 200,
      body: { ...installed(), url: `${origin}/stopped` },
    });
  });

  it("reports Headroom installed and running", async () => {
    await updateSettings({ headroomUrl: origin });
    stubHeadroom();
    stubPython({ packages: HEADROOM_WITH_CODE });

    expect(await call("GET", "/api/headroom/status")).toEqual({
      status: 200,
      body: { ...installed(), running: true, url: origin },
    });
  });
});

describe("/api/headroom/extras", () => {
  it("installs only known extras and answers with what pip then lists", async () => {
    stubHeadroom();
    stubPython({ packages: HEADROOM_WITH_CODE });

    const extras = ["code", "image", "x]; touch injected"];
    expect(await call("POST", "/api/headroom/extras", { extras })).toEqual({
      status: 200,
      body: {
        success: true,
        code: 0,
        spec: "headroom-ai[proxy,code]",
        installed: true,
        version: "0.26.0",
        extras: { code: true, ml: false },
      },
    });
    expect((await call("GET", "/api/headroom/extras?log=1")).body.log).toBe(
      "-m pip install --upgrade headroom-ai[proxy,code]",
    );
  });

  it("removes only the packages behind a known extra", async () => {
    stubHeadroom();
    stubPython({ packages: HEADROOM_WITH_CODE });

    expect(await call("DELETE", "/api/headroom/extras", { extras: ["ml", "pip"] })).toEqual({
      status: 200,
      body: {
        success: true,
        code: 0,
        removed: ["torch", "huggingface-hub"],
        installed: true,
        version: "0.26.0",
        extras: { code: true, ml: false },
      },
    });
    expect((await call("GET", "/api/headroom/extras?log=1")).body.log).toBe(
      "-m pip uninstall -y torch huggingface-hub",
    );
  });

  it.each([
    ["POST", "INSTALL_FAILED", "pip install exited with code=3 — see headroom/install.log"],
    ["DELETE", "UNINSTALL_FAILED", "pip uninstall exited with code=3 — see headroom/install.log"],
  ])("%s answers %s when pip fails", async (method, code, error) => {
    stubHeadroom();
    stubPython({ packages: HEADROOM_WITH_CODE, pipExitCode: 3 });

    expect(await call(method, "/api/headroom/extras", { extras: ["code"] })).toEqual({
      status: 500,
      body: { error, code },
    });
  });

  it.each(["POST", "DELETE"])("%s answers NO_PYTHON without a Python", async (method) => {
    expect(await call(method, "/api/headroom/extras", { extras: ["code"] })).toEqual({
      status: 400,
      body: { error: "Python >= 3.10 not found", code: "NO_PYTHON" },
    });
  });

  it("refuses to install extras when only Python is there", async () => {
    stubPython({ packages: [] });

    const { status, body } = await call("POST", "/api/headroom/extras", { extras: ["code"] });
    expect([status, body.code]).toEqual([400, "NOT_INSTALLED"]);
  });
});

describe("starting Headroom", () => {
  it.each(["/api/headroom/start", "/api/headroom/restart"])(
    "%s answers NOT_INSTALLED without the command",
    async (path) => {
      expect(await call("POST", path)).toEqual({
        status: 400,
        body: { error: "Headroom CLI not installed", code: "NOT_INSTALLED" },
      });
    },
  );

  it("spawns one proxy for two starts at once", async () => {
    stubHeadroom({ proxy: `echo spawned >> spawns\n${HOLD_UNTIL_RELEASED}\nexit 1` });

    const starts = [call("POST", "/api/headroom/start"), call("POST", "/api/headroom/start")];
    const second = await Promise.race(starts);
    await untilHolding();
    release();
    const answers = await Promise.all(starts);

    expect(second.body).toEqual({ success: true, pid: expect.any(Number), alreadyRunning: true });
    expect(answers.map(({ body }) => body.code)).toContain("EARLY_EXIT");
    expect(readFileSync(stubFile("spawns"), "utf8")).toBe("spawned\n");
  });
});
