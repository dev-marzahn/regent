import { EventEmitter } from "node:events";
import fs from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import * as fc from "fast-check";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import {
  clearCodexSession,
  registerCodexSession,
  startCodexProxy,
  stopCodexProxy,
} from "../../src/lib/oauth/utils/server.js";
import { createTempDataDir, openIsolatedDb } from "./helpers/libSharedDb.js";

const require = createRequire(import.meta.url);

describe("API key masking in usage stats and history", () => {
  it("never exposes the raw key in usage stats or history", async () => {
    const handle = await openIsolatedDb("regent-mask-usage-");
    try {
      const { db } = handle;
      const rawKey = "sk-machine-secret-abcdef-1234";
      await db.saveRequestUsage({
        provider: "openai",
        model: "gpt-4",
        connectionId: "c1",
        apiKey: rawKey,
        tokens: { prompt_tokens: 10, completion_tokens: 5 },
        status: "ok",
      });
      for (const period of ["24h", "7d"]) {
        const stats = await db.getUsageStats(period);
        expect(Object.keys(stats.byApiKey).length).toBeGreaterThan(0);
        expect(JSON.stringify(stats.byApiKey)).not.toContain(rawKey);
      }
      const history = await db.getUsageHistory({ provider: "openai" });
      expect(history.length).toBeGreaterThan(0);
      expect(JSON.stringify(history)).not.toContain(rawKey);
    } finally {
      handle.close();
    }
  });
});

describe("outbound proxy URL validation", () => {
  const clearProxyEnv = () => {
    delete process.env.HTTP_PROXY;
    delete process.env.HTTPS_PROXY;
    delete process.env.ALL_PROXY;
    delete process.env.NINE_ROUTER_PROXY_MANAGED;
    delete process.env.NINE_ROUTER_PROXY_URL;
    delete process.env.NINE_ROUTER_NO_PROXY;
    delete process.env.NO_PROXY;
  };

  beforeEach(clearProxyEnv);
  afterEach(clearProxyEnv);

  it("applies valid http, https, and socks5 proxy URLs", async () => {
    vi.resetModules();
    const { applyOutboundProxyEnv } = await import("../../src/lib/network/outboundProxy.js");

    const host = fc.constantFrom("proxy.example.com", "10.0.0.2", "gateway.local");
    const port = fc.integer({ min: 1024, max: 65535 });

    await fc.assert(
      fc.property(fc.constantFrom("http", "https", "socks5"), host, port, (scheme, h, p) => {
        clearProxyEnv();
        const url = `${scheme}://${h}:${p}`;
        applyOutboundProxyEnv({ outboundProxyEnabled: true, outboundProxyUrl: url });
        if (scheme === "socks5") {
          expect(process.env.ALL_PROXY).toBe(url);
        } else {
          expect(process.env.HTTP_PROXY).toContain(`${scheme}://${h}:${p}`);
          expect(process.env.HTTPS_PROXY).toContain(`${scheme}://${h}:${p}`);
        }
      }),
    );
  });

  it("rejects proxy URLs with shell metacharacters or disallowed schemes", async () => {
    vi.resetModules();
    const { applyOutboundProxyEnv } = await import("../../src/lib/network/outboundProxy.js");

    const badUrls = fc.oneof(
      fc.constantFrom("\n", "\r", "`", "$").map((ch) => `http://proxy.example.com:8080/${ch}cmd`),
      fc.constantFrom(
        "file:///etc/passwd",
        "javascript:alert(1)",
        "ftp://proxy.example.com:21",
        "data:text/plain,hi",
      ),
    );

    await fc.assert(
      fc.property(badUrls, (outboundProxyUrl) => {
        clearProxyEnv();
        applyOutboundProxyEnv({ outboundProxyEnabled: true, outboundProxyUrl });
        expect(process.env.HTTP_PROXY).toBeUndefined();
        expect(process.env.HTTPS_PROXY).toBeUndefined();
        expect(process.env.ALL_PROXY).toBeUndefined();
      }),
    );
  });
});

describe("OAuth callback HTML escaping", () => {
  it("escapes HTML special characters in callback error descriptions", async () => {
    const state = "xss-escape-check";
    registerCodexSession({
      state,
      codeVerifier: "verifier",
      redirectUri: "http://localhost:1455/callback",
    });
    try {
      const started = await startCodexProxy(20128);
      expect(started.success).toBe(true);

      const payload = `<script>alert("xss")</script>'&`;
      const res = await fetch(
        `http://127.0.0.1:1455/callback?state=${state}&error=access_denied&error_description=${encodeURIComponent(payload)}`,
      );
      const html = await res.text();
      expect(res.status).toBe(200);
      expect(html).not.toContain("<script>alert");
      expect(html).toContain("&lt;script&gt;alert(&quot;xss&quot;)&lt;/script&gt;&#39;&amp;");
    } finally {
      clearCodexSession(state);
      stopCodexProxy();
    }
  });
});

describe("MITM startup lock file and restart guard", () => {
  let dirHandle;

  function loadIsolatedManager() {
    delete require.cache[require.resolve("../../src/mitm/paths.js")];
    delete require.cache[require.resolve("../../src/mitm/manager.js")];
    return require("../../src/mitm/manager.js");
  }

  function createFakeChild(pid) {
    const child = new EventEmitter();
    child.pid = pid;
    child.killed = false;
    child.stdout = new EventEmitter();
    child.stderr = new EventEmitter();
    child.stdin = { write: vi.fn(), end: vi.fn() };
    child.kill = vi.fn(() => {
      child.killed = true;
    });
    return child;
  }

  function createNetServerStub(eventName, errorCode) {
    const server = new EventEmitter();
    server.listen = () => {
      queueMicrotask(() => {
        if (eventName === "error") {
          const err = new Error(errorCode);
          err.code = errorCode;
          server.emit("error", err);
        } else {
          server.emit("listening");
        }
      });
    };
    server.close = (cb) => cb?.();
    return server;
  }

  function createHealthyHttpsStub(pid) {
    return (_opts, onResponse) => {
      const req = new EventEmitter();
      req.end = () => {
        const res = new EventEmitter();
        onResponse(res);
        queueMicrotask(() => {
          res.emit("data", JSON.stringify({ ok: true, pid }));
          res.emit("end");
        });
      };
      return req;
    };
  }

  beforeEach(() => {
    dirHandle = createTempDataDir("regent-mitm-security-");
    const mitmDir = path.join(dirHandle.tempDir, "mitm");
    fs.mkdirSync(mitmDir, { recursive: true });
    fs.writeFileSync(path.join(mitmDir, "rootCA.crt"), "cert");
    fs.writeFileSync(path.join(mitmDir, "rootCA.key"), "key");
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    delete require.cache[require.resolve("../../src/mitm/paths.js")];
    delete require.cache[require.resolve("../../src/mitm/manager.js")];
    dirHandle?.restore();
  });

  it("refuses concurrent startup when a live PID holds .mitm.lock", async () => {
    const cp = require("child_process");
    const spawnSpy = vi.spyOn(cp, "spawn");
    const manager = loadIsolatedManager();

    const lockFile = path.join(dirHandle.tempDir, "mitm", ".mitm.lock");
    fs.writeFileSync(lockFile, String(process.pid));

    await expect(manager.startServer("key", "pw")).rejects.toThrow(/lock contention/);
    expect(fs.existsSync(lockFile)).toBe(true);
    expect(spawnSpy).not.toHaveBeenCalled();
  });

  it("reclaims a stale .mitm.lock and cleans it up when startup fails", async () => {
    const cp = require("child_process");
    const net = require("net");
    const dnsConfig = require("../../src/mitm/dns/dnsConfig.js");
    const portOwner = require("../../src/mitm/portOwner.js");

    vi.spyOn(cp, "exec").mockImplementation((_cmd, _opts, cb) => {
      if (typeof cb === "function") cb(null, "", "");
    });
    vi.spyOn(dnsConfig, "isSudoAvailable").mockReturnValue(false);
    vi.spyOn(dnsConfig, "execWithPassword").mockResolvedValue("");
    vi.spyOn(net, "createServer").mockImplementation(() =>
      createNetServerStub("error", "EADDRINUSE"),
    );
    vi.spyOn(portOwner, "getPortOwner").mockReturnValue({ unknown: true, reason: "busy" });

    const manager = loadIsolatedManager();
    const lockFile = path.join(dirHandle.tempDir, "mitm", ".mitm.lock");
    fs.writeFileSync(lockFile, "999999999");

    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const pending = manager.startServer("key", "pw").catch((err) => err);
    await vi.advanceTimersByTimeAsync(500);
    const err = await pending;
    expect(err).toBeInstanceOf(Error);
    expect(err.message).toMatch(/Port 443 is already in use/);
    expect(fs.existsSync(lockFile)).toBe(false);
  });

  function setupRestartFixture() {
    const cp = require("child_process");
    const https = require("https");
    const net = require("net");
    const dnsConfig = require("../../src/mitm/dns/dnsConfig.js");
    const certInstall = require("../../src/mitm/cert/install.js");
    const rootCA = require("../../src/mitm/cert/rootCA.js");
    const portOwner = require("../../src/mitm/portOwner.js");

    const state = { failStart: false, spawnCount: 0 };
    const firstChild = createFakeChild(42424);
    const secondChild = createFakeChild(42425);

    vi.spyOn(cp, "exec").mockImplementation((_cmd, _opts, cb) => {
      if (typeof cb === "function") cb(null, "", "");
    });
    const spawnSpy = vi.spyOn(cp, "spawn").mockImplementation(() => {
      state.spawnCount += 1;
      return state.spawnCount === 1 ? firstChild : secondChild;
    });
    vi.spyOn(dnsConfig, "isSudoAvailable").mockReturnValue(false);
    vi.spyOn(dnsConfig, "execWithPassword").mockResolvedValue("");
    vi.spyOn(dnsConfig, "checkAllDNSStatus").mockReturnValue({});
    vi.spyOn(certInstall, "checkCertInstalled").mockResolvedValue(true);
    vi.spyOn(rootCA, "isCertExpired").mockReturnValue(false);
    vi.spyOn(portOwner, "getPortOwner").mockReturnValue({ unknown: true, reason: "busy" });
    vi.spyOn(net, "createServer").mockImplementation(() =>
      state.failStart
        ? createNetServerStub("error", "EADDRINUSE")
        : createNetServerStub("listening"),
    );
    vi.spyOn(https, "request").mockImplementation(createHealthyHttpsStub(42424));

    const getSettingsSpy = vi.fn().mockResolvedValue({ mitmEnabled: true });
    const manager = loadIsolatedManager();
    manager.initDbHooks(getSettingsSpy, vi.fn().mockResolvedValue(undefined));

    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });

    async function startInitialServer() {
      const pending = manager.startServer("api-key", "pw");
      await vi.runAllTimersAsync();
      return pending;
    }

    return {
      state,
      firstChild,
      secondChild,
      spawnSpy,
      getSettingsSpy,
      manager,
      startInitialServer,
    };
  }

  it("prevents overlapping restart schedules when exit fires twice", async () => {
    const { firstChild, getSettingsSpy, startInitialServer } = setupRestartFixture();

    const started = await startInitialServer();
    expect(started).toEqual({ running: true, pid: 42424 });
    expect(fs.existsSync(path.join(dirHandle.tempDir, "mitm", ".mitm.lock"))).toBe(false);

    getSettingsSpy.mockReset();
    getSettingsSpy.mockResolvedValue({ mitmEnabled: false });
    firstChild.emit("exit", 1);
    firstChild.emit("exit", 1);

    await vi.runAllTimersAsync();
    expect(getSettingsSpy).toHaveBeenCalledTimes(1);
  });

  it("caps automatic restarts at the retry limit and stops scheduling", async () => {
    const { state, firstChild, getSettingsSpy, startInitialServer } = setupRestartFixture();

    await startInitialServer();
    state.failStart = true;
    getSettingsSpy.mockClear();

    firstChild.emit("exit", 1);
    await vi.runAllTimersAsync();

    expect(getSettingsSpy).toHaveBeenCalledTimes(5);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("resets the restart guard after max attempts so a manual start succeeds", async () => {
    const { state, firstChild, spawnSpy, manager, startInitialServer } = setupRestartFixture();

    await startInitialServer();
    state.failStart = true;
    firstChild.emit("exit", 1);
    await vi.runAllTimersAsync();

    state.failStart = false;
    const restart = manager.startServer("api-key", "pw");
    await vi.runAllTimersAsync();
    await restart;

    expect(spawnSpy).toHaveBeenCalledTimes(2);
  });

  it("resets the restart counter after the uptime reset window elapses", async () => {
    const { state, firstChild, getSettingsSpy, startInitialServer } = setupRestartFixture();

    await startInitialServer();
    state.failStart = true;
    firstChild.emit("exit", 1);
    await vi.runAllTimersAsync();

    getSettingsSpy.mockClear();
    firstChild.emit("exit", 1);
    await vi.runAllTimersAsync();
    expect(getSettingsSpy).toHaveBeenCalledTimes(0);

    getSettingsSpy.mockResolvedValue({ mitmEnabled: false });
    vi.spyOn(Date, "now").mockReturnValue(Date.now() + 60001);
    firstChild.emit("exit", 1);
    await vi.runAllTimersAsync();
    expect(getSettingsSpy).toHaveBeenCalledTimes(1);
  });
});
