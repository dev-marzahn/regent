import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import * as fc from "fast-check";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";

const fetchMock = vi.hoisted(() => vi.fn());
vi.mock("../../open-sse/utils/proxyFetch.js", () => ({
  proxyAwareFetch: (...args) => fetchMock(...args),
}));

const refreshMiniMaxMock = vi.hoisted(() => vi.fn());
vi.mock("../../open-sse/services/tokenRefresh.js", () => ({
  refreshMiniMaxCodeToken: refreshMiniMaxMock,
}));

const getLeaseTokenMock = vi.hoisted(() => vi.fn());
const invalidateLeaseTokenMock = vi.hoisted(() => vi.fn());
vi.mock("../../open-sse/services/minimaxCodeLease.js", async (importOriginal) => ({
  ...(await importOriginal()),
  getLeaseToken: getLeaseTokenMock,
  invalidateLeaseToken: invalidateLeaseTokenMock,
}));

import {
  AUTH_LEASE_MAX_FRAME_BYTES,
  AuthLeaseError,
  DEFAULT_MCODE_DATA_DIR,
  assertLeasePlatformSupported,
  assertOwnedByCurrentUser,
  validateLeaseResult,
  FrameDecoder,
  createTokenManager,
  encodeFrame,
  isLeaseConnection,
  resolveLeaseEndpoint,
  resolveMcodeDataDir,
  requestLease,
} from "../../open-sse/services/minimaxCodeLease.js";

const { MinimaxCodeExecutor } = await import("../../open-sse/executors/minimax-code.js");

describe("lease wire protocol: frame codec", () => {
  it("round-trips JSON payloads through the 4-byte length prefix and reassembles split chunks", () => {
    const payload = { version: 1, method: "lease", minValidityMs: 300000 };
    const frame = encodeFrame(payload);
    expect(frame.readUInt32BE(0)).toBe(frame.length - 4);
    expect(new FrameDecoder().push(frame)).toEqual([payload]);

    const decoder = new FrameDecoder();
    const a = encodeFrame({ ok: true });
    const b = encodeFrame({ ok: false, error: { code: "AUTH_REQUIRED" } });
    expect(decoder.push(a.subarray(0, 2))).toEqual([]);
    expect(decoder.push(Buffer.concat([a.subarray(2), b.subarray(0, 5)]))).toEqual([{ ok: true }]);
    expect(decoder.push(b.subarray(5))).toEqual([{ ok: false, error: { code: "AUTH_REQUIRED" } }]);
  });

  it("rejects out-of-bounds payloads and non-JSON frames", () => {
    expect(() => encodeFrame({ big: "x".repeat(AUTH_LEASE_MAX_FRAME_BYTES) })).toThrow(
      AuthLeaseError,
    );

    const bad = Buffer.alloc(8);
    bad.writeUInt32BE(0, 0);
    expect(() => new FrameDecoder().push(bad)).toThrow(/invalid frame length/);

    const oversized = Buffer.alloc(4);
    oversized.writeUInt32BE(AUTH_LEASE_MAX_FRAME_BYTES + 1, 0);
    expect(() => new FrameDecoder().push(oversized)).toThrow(/invalid frame length/);

    const notJson = Buffer.alloc(8);
    notJson.writeUInt32BE(4, 0);
    notJson.write("nope", 4);
    expect(() => new FrameDecoder().push(notJson)).toThrow(/non-JSON/);
  });
});

describe("lease endpoint resolution", () => {
  it("hashes normalized win32 data dir into pipe name, places unix socket under run/, and rejects relative paths", () => {
    const forward = resolveLeaseEndpoint("C:/Users/u/.MiniMax", "win32");
    const backward = resolveLeaseEndpoint("C:\\Users\\u\\.MiniMax\\", "win32");
    expect(forward).toEqual(backward);

    expect(forward.endpoint).toBe("\\\\.\\pipe\\mcode-auth-lease-dceac41540fe41e2");
    expect(forward.capabilityFile).toBe("C:\\Users\\u\\.MiniMax\\run\\mcode-auth-lease-v1.cap");

    const ep = resolveLeaseEndpoint("/home/u/.minimax", "linux");
    expect(ep.transport).toBe("unix");
    expect(ep.endpoint).toBe(path.join("/home/u/.minimax", "run", "mcode-auth-lease-v1.sock"));
    expect(ep.capabilityFile).toBe(path.join("/home/u/.minimax", "run", "mcode-auth-lease-v1.cap"));

    expect(() => resolveLeaseEndpoint("relative/path", "win32")).toThrow(AuthLeaseError);
    expect(() => resolveLeaseEndpoint("relative/path", "linux")).toThrow(AuthLeaseError);
  });
});

describe("lease platform gate", () => {
  const realPlatform = Object.getOwnPropertyDescriptor(process, "platform");
  afterEach(() => Object.defineProperty(process, "platform", realPlatform));

  it("allows macOS and Linux and refuses Windows without touching filesystem or sockets", async () => {
    expect(() => assertLeasePlatformSupported("darwin")).not.toThrow();
    expect(() => assertLeasePlatformSupported("linux")).not.toThrow();
    expect(() => assertLeasePlatformSupported("win32")).toThrow(/macOS and Linux/);

    const readSpy = vi.spyOn(fs, "readFileSync");
    const connectSpy = vi.spyOn(net, "connect");
    Object.defineProperty(process, "platform", { ...realPlatform, value: "win32" });
    await expect(requestLease("C:\\Users\\u\\.minimax")).rejects.toMatchObject({
      code: "UNSUPPORTED_PLATFORM",
    });
    expect(readSpy).not.toHaveBeenCalled();
    expect(connectSpy).not.toHaveBeenCalled();
    readSpy.mockRestore();
    connectSpy.mockRestore();
  });
});

describe("lease token manager", () => {
  beforeEach(() => vi.clearAllMocks());

  const fresh = (token) => ({
    accessToken: token,
    expiresAtMs: Date.now() + 5 * 60 * 1000,
    generation: 1,
  });

  it("caches fresh leases, re-leases inside 60s margin, and drops cache on invalidate", async () => {
    const seq = [fresh("t1"), fresh("t2")];
    const leaseFn = vi.fn(async () => seq.shift() || fresh("t2"));
    const manager = createTokenManager({ requestLease: leaseFn });

    await manager.getToken("/data");
    await manager.getToken("/data");
    expect(leaseFn).toHaveBeenCalledTimes(1);

    manager.invalidate("upstream 401");
    expect((await manager.getToken("/data")).accessToken).toBe("t2");
    expect(leaseFn).toHaveBeenCalledTimes(2);

    const expiringSeq = [
      { accessToken: "e1", expiresAtMs: Date.now() + 30 * 1000, generation: 1 },
      fresh("e2"),
    ];
    const expiringFn = vi.fn(async () => expiringSeq.shift());
    const expiringManager = createTokenManager({ requestLease: expiringFn });
    await expiringManager.getToken("/data");
    await expiringManager.getToken("/data");
    expect(expiringFn).toHaveBeenCalledTimes(2);
  });

  it("collapses concurrent requests into a single lease", async () => {
    let release;
    const gate = new Promise((resolve) => {
      release = resolve;
    });
    const leaseFn = vi.fn(async () => {
      await gate;
      return fresh("t1");
    });
    const manager = createTokenManager({ requestLease: leaseFn });

    const pendingA = manager.getToken("/data");
    const pendingB = manager.getToken("/data");
    release();
    const [a, b] = await Promise.all([pendingA, pendingB]);

    expect(a.accessToken).toBe("t1");
    expect(b.accessToken).toBe("t1");
    expect(leaseFn).toHaveBeenCalledTimes(1);
  });
});

describe("mcode data dir, broker trust, and reply validation", () => {
  const ORIGINAL_ENV = process.env.MINIMAX_DESKTOP_DATA_DIR;
  afterEach(() => {
    if (ORIGINAL_ENV === undefined) delete process.env.MINIMAX_DESKTOP_DATA_DIR;
    else process.env.MINIMAX_DESKTOP_DATA_DIR = ORIGINAL_ENV;
  });

  it("keys lease mode on mcode-lease and resolves data dir from env or default only", () => {
    expect(isLeaseConnection({ authType: "mcode-lease" })).toBe(true);
    expect(isLeaseConnection({ authType: "oauth", refreshToken: "r" })).toBe(false);
    expect(isLeaseConnection(null)).toBe(false);

    process.env.MINIMAX_DESKTOP_DATA_DIR = "/env/dir";
    expect(resolveMcodeDataDir({ providerSpecificData: { mcodeDataDir: "/conn/dir" } })).toBe(
      path.resolve("/env/dir"),
    );
    expect(resolveMcodeDataDir({ providerSpecificData: {} })).toBe(path.resolve("/env/dir"));
    delete process.env.MINIMAX_DESKTOP_DATA_DIR;
    expect(resolveMcodeDataDir({ providerSpecificData: { mcodeDataDir: "/var/run" } })).toBe(
      DEFAULT_MCODE_DATA_DIR,
    );
    expect(resolveMcodeDataDir({})).toBe(DEFAULT_MCODE_DATA_DIR);
  });

  it("enforces POSIX ownership, mode, kind, and redacts missing broker paths", () => {
    const stat = (over = {}) => ({
      uid: 501,
      mode: 0o700,
      isDirectory: () => over.kind === "dir",
      isSocket: () => over.kind === "socket",
      isFile: () => over.kind === "file",
      ...over,
    });
    const check = (entry, kind, s) =>
      assertOwnedByCurrentUser(entry, kind, { uid: 501, lstat: () => s });

    expect(() => check("/d", "dir", stat({ kind: "dir" }))).not.toThrow();
    expect(() => check("/s", "socket", stat({ kind: "socket", mode: 0o755 }))).not.toThrow();
    expect(() => check("/c", "file", stat({ kind: "file", mode: 0o600 }))).not.toThrow();

    expect(() => check("/s", "socket", stat({ kind: "socket", uid: 0 }))).toThrow(
      /not owned by this user/,
    );
    expect(() => check("/d", "dir", stat({ kind: "dir", mode: 0o777 }))).toThrow(AuthLeaseError);
    expect(() => check("/d", "dir", stat({ kind: "dir", mode: 0o720 }))).toThrow(AuthLeaseError);
    expect(() => check("/c", "file", stat({ kind: "symlink" }))).toThrow(AuthLeaseError);

    const missing = () =>
      assertOwnedByCurrentUser("/home/u/.minimax/run", "dir", {
        uid: 501,
        lstat: () => {
          throw Object.assign(new Error("nope"), { code: "ENOENT" });
        },
      });
    try {
      missing();
      expect.unreachable();
    } catch (error) {
      expect(error.code).toBe("BROKER_UNAVAILABLE");
      expect(error.message).toMatch(/ENOENT/);
      expect(error.message).not.toContain("/home/u");
    }
  });

  it("accepts printable tokens with numeric expiry and rejects invalid tokens or expiries", async () => {
    const exp = Date.now() + 300000;
    expect(
      validateLeaseResult({ accessToken: "eyJ.abc-_", expiresAtMs: exp, generation: 2 }),
    ).toEqual({
      accessToken: "eyJ.abc-_",
      expiresAtMs: exp,
      generation: 2,
    });

    await fc.assert(
      fc.property(
        fc.string({ maxLength: 32 }),
        fc.constantFrom(" ", "\t", "\r", "\n", "\r\n"),
        fc.string({ maxLength: 32 }),
        (prefix, badChar, suffix) => {
          expect(() =>
            validateLeaseResult({ accessToken: `${prefix}${badChar}${suffix}`, expiresAtMs: exp }),
          ).toThrow(AuthLeaseError);
        },
      ),
      { numRuns: 30 },
    );
    expect(() =>
      validateLeaseResult({ accessToken: "x".repeat(16 * 1024 + 1), expiresAtMs: exp }),
    ).toThrow(AuthLeaseError);
    expect(() => validateLeaseResult({ accessToken: "t", expiresAtMs: "soon" })).toThrow(/expiry/);
  });

  it.each([undefined, "", 42])("rejects non-token value %o", (accessToken) => {
    expect(() => validateLeaseResult({ accessToken, expiresAtMs: Date.now() + 300000 })).toThrow(
      AuthLeaseError,
    );
  });
});

describe("MinimaxCodeExecutor lease wiring", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    fetchMock.mockResolvedValue(
      new Response("{}", { status: 200, headers: { "content-type": "application/json" } }),
    );
  });

  it("borrows a leased token for mcode-lease connections and leaves oauth credentials untouched", async () => {
    getLeaseTokenMock.mockResolvedValue({
      accessToken: "leased-1",
      expiresAtMs: Date.now() + 300000,
      generation: 3,
    });
    const ex = new MinimaxCodeExecutor("minimax-code");

    await ex.execute({
      model: "MiniMax-M3",
      body: { messages: [] },
      stream: false,
      credentials: { authType: "mcode-lease" },
    });
    expect(getLeaseTokenMock).toHaveBeenCalledWith(
      expect.objectContaining({ authType: "mcode-lease" }),
      undefined,
    );
    expect(fetchMock.mock.calls[0][1].headers.Authorization).toBe("Bearer leased-1");

    vi.clearAllMocks();
    fetchMock.mockResolvedValue(
      new Response("{}", { status: 200, headers: { "content-type": "application/json" } }),
    );
    await ex.execute({
      model: "MiniMax-M3",
      body: { messages: [] },
      stream: false,
      credentials: { authType: "oauth", accessToken: "stored-1", refreshToken: "r1" },
    });
    expect(getLeaseTokenMock).not.toHaveBeenCalled();
    expect(fetchMock.mock.calls[0][1].headers.Authorization).toBe("Bearer stored-1");
  });

  it("refreshes lease connections via invalidate+lease, fails over on unavailable broker, and keeps oauth refresh", async () => {
    const ex = new MinimaxCodeExecutor("minimax-code");

    getLeaseTokenMock.mockResolvedValueOnce({
      accessToken: "leased-2",
      expiresAtMs: Date.now() + 300000,
      generation: 4,
    });
    expect(await ex.refreshCredentials({ authType: "mcode-lease" })).toEqual({
      accessToken: "leased-2",
      leasedToken: true,
    });
    expect(invalidateLeaseTokenMock).toHaveBeenCalled();
    expect(refreshMiniMaxMock).not.toHaveBeenCalled();

    getLeaseTokenMock.mockRejectedValueOnce(new AuthLeaseError("BROKER_UNAVAILABLE"));
    expect(await ex.refreshCredentials({ authType: "mcode-lease" })).toBeNull();

    refreshMiniMaxMock.mockResolvedValueOnce({ accessToken: "a", refreshToken: "r2" });
    expect(await ex.refreshCredentials({ authType: "oauth", refreshToken: "r1" })).toEqual({
      accessToken: "a",
      refreshToken: "r2",
    });
    expect(refreshMiniMaxMock).toHaveBeenCalledWith("minimax-code", "r1", undefined);
  });
});

describe.skipIf(process.platform === "win32")("requestLease over a unix socket", () => {
  const CAP = "A".repeat(43);
  let dataDir;
  let server;

  async function startBroker(reply) {
    dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "mcl-"));
    fs.chmodSync(dataDir, 0o700);
    const run = path.join(dataDir, "run");
    fs.mkdirSync(run, { mode: 0o700 });
    fs.writeFileSync(path.join(run, "mcode-auth-lease-v1.cap"), CAP, { mode: 0o600 });
    const sock = path.join(run, "mcode-auth-lease-v1.sock");
    server = net.createServer((conn) => {
      const decoder = new FrameDecoder();
      conn.on("data", (chunk) => {
        for (const req of decoder.push(chunk)) conn.write(reply(req));
      });
    });
    await new Promise((resolve) => server.listen(sock, resolve));
    fs.chmodSync(sock, 0o700);
  }

  async function stopBroker() {
    if (server) await new Promise((resolve) => server.close(resolve));
    server = null;
    if (dataDir) fs.rmSync(dataDir, { recursive: true, force: true });
    dataDir = null;
  }

  afterEach(stopBroker);

  it("sends capability and returns validated lease", async () => {
    let seen;
    await startBroker((req) => {
      seen = req;
      return encodeFrame({
        ok: true,
        result: { accessToken: "tok-1", expiresAtMs: Date.now() + 300000, generation: 7 },
      });
    });
    const lease = await requestLease(dataDir);
    expect(lease).toMatchObject({ accessToken: "tok-1", generation: 7 });
    expect(seen).toMatchObject({ capability: CAP, method: "lease", version: 1 });
    expect(seen.requestId).toMatch(/^regent-lease-/);
  });

  it("rejects oversized frame headers, maps broker errors, and refuses world-writable run dirs", async () => {
    await startBroker(() => {
      const b = Buffer.alloc(4);
      b.writeUInt32BE(AUTH_LEASE_MAX_FRAME_BYTES + 1, 0);
      return b;
    });
    await expect(requestLease(dataDir)).rejects.toMatchObject({ code: "PROTOCOL_MISMATCH" });
    await stopBroker();

    await startBroker(() => encodeFrame({ ok: false, error: { code: "AUTH_REQUIRED" } }));
    await expect(requestLease(dataDir)).rejects.toMatchObject({ code: "AUTH_REQUIRED" });
    await stopBroker();

    await startBroker(() => encodeFrame({ ok: true, result: { expiresAtMs: 1 } }));
    await expect(requestLease(dataDir)).rejects.toMatchObject({ code: "PROTOCOL_MISMATCH" });
    await stopBroker();

    await startBroker(() =>
      encodeFrame({ ok: true, result: { accessToken: "t", expiresAtMs: Date.now() + 300000 } }),
    );
    fs.chmodSync(path.join(dataDir, "run"), 0o777);
    await expect(requestLease(dataDir)).rejects.toMatchObject({ code: "BROKER_UNTRUSTED" });
  });
});
