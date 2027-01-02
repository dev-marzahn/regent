const http = require("http");
const path = require("path");
const fs = require("fs");
const crypto = require("crypto");
const net = require("net");
const { once } = require("events");
const { pathToFileURL } = require("url");

const origCreate = http.createServer.bind(http);

// Per-process secret proving x-9r-real-ip was stamped below rather than sent by the client.
// A bare `next start` / `next dev` never loads this file, so it cannot produce a matching
// header even though the env var is inherited by child processes. Named like x-9r-cli-token
// so the request-detail header sanitizer redacts it too.
const PEER_TOKEN = crypto.randomBytes(24).toString("hex");
process.env.NINEROUTER_PEER_TOKEN = PEER_TOKEN;

// Reverse proxies besides loopback whose forwarding headers are believed: comma-separated
// IPs or CIDRs, e.g. TRUSTED_PROXIES="172.16.0.0/12,173.245.48.0/20,2400:cb00::/32".
// List every hop that appends to X-Forwarded-For (a CDN in front of the proxy too): the client
// is the first entry from the right that is not listed, so entries a client forged on the left
// of the real one are never used. Unset means only loopback proxies are trusted.
let trustedProxyCache = { raw: null, list: null };

function trustedProxyList() {
  const raw = process.env.TRUSTED_PROXIES || "";
  if (raw === trustedProxyCache.raw) return trustedProxyCache.list;
  const list = new net.BlockList();
  let count = 0;
  for (const item of raw.split(",").map((s) => s.trim()).filter(Boolean)) {
    const [addr, bits] = item.split("/");
    try {
      const version = net.isIP(addr);
      if (!version) throw new Error("not an IP");
      const family = version === 6 ? "ipv6" : "ipv4";
      if (bits === undefined) {
        list.addAddress(addr, family);
      } else {
        if (!/^\d+$/.test(bits)) throw new Error("bad prefix");
        list.addSubnet(addr, Number(bits), family);
      }
      count++;
    } catch {
      console.warn(`[custom-server] ignoring invalid TRUSTED_PROXIES entry: ${item}`);
    }
  }
  trustedProxyCache = { raw, list: count ? list : null };
  return trustedProxyCache.list;
}

function isTrustedProxy(ip) {
  const list = trustedProxyList();
  if (!list || typeof ip !== "string") return false;
  const bare = ip.startsWith("::ffff:") && net.isIP(ip.slice(7)) === 4 ? ip.slice(7) : ip;
  const version = net.isIP(bare);
  return version !== 0 && list.check(bare, version === 6 ? "ipv6" : "ipv4");
}

const PROXY_MARKER_HEADERS = ["forwarded", "x-forwarded-host", "x-forwarded-proto", "via", "cf-connecting-ip"];

function clientIpFromForwardedChain(xff) {
  const hops = String(xff).split(",").map((s) => s.trim()).filter(Boolean);
  for (let i = hops.length - 1; i >= 0; i--) {
    if (isTrustedProxy(hops[i])) continue;
    return net.isIP(hops[i]) ? hops[i] : "";
  }
  return "";
}

// Direct/public sockets stay keyed by the unspoofable peer address. Forwarding headers are
// believed only from a loopback proxy or a peer listed in TRUSTED_PROXIES.
function resolveClientIp(socketIp, xff, xRealIp) {
  const isLoopbackProxy = socketIp === "127.0.0.1" || socketIp === "::1" || socketIp === "::ffff:127.0.0.1";
  if (isLoopbackProxy) {
    const proxyIp = xRealIp || (xff ? String(xff).split(",")[0].trim() : "");
    return proxyIp || socketIp;
  }
  // X-Real-IP is ignored here: a client can pass its own value straight through the proxy.
  if (xff && isTrustedProxy(socketIp)) return clientIpFromForwardedChain(xff) || socketIp;
  return socketIp;
}

let backgroundRefreshStarted = false;

function startBackgroundTokenRefreshFromCustomServer() {
  if (backgroundRefreshStarted) return;
  backgroundRefreshStarted = true;
  // Prefer source path (repo / standalone that still has src). Fail-open if missing
  // — initializeApp also starts the same scheduler when the Next app boots.
  const modPath = path.join(__dirname, "src", "sse", "services", "backgroundTokenRefresh.js");
  import(pathToFileURL(modPath).href)
    .then((m) => {
      try {
        m.startBackgroundTokenRefresh();
      } catch (e) {
        console.error("[BackgroundTokenRefresh] start failed:", e && e.message ? e.message : e);
      }
      const stop = () => {
        try {
          m.stopBackgroundTokenRefresh();
        } catch {
          /* ignore */
        }
      };
      process.once("SIGINT", stop);
      process.once("SIGTERM", stop);
    })
    .catch((e) => {
      // Expected in published CLI standalone (src/ not on disk). App bootstrap covers it.
      if (process.env.DEBUG_BACKGROUND_TOKEN_REFRESH) {
        console.error("[BackgroundTokenRefresh] import failed:", e && e.message ? e.message : e);
      }
    });
}

const UNCHECKED_BODY_LIMIT = 1024 * 1024;
const UPGRADE_HEADERS = new Set(["connection", "upgrade", "http2-settings"]);
const REFUSAL_DELIVERY_MS = 1000;

function http1RequestHead({ method, url, httpVersion, rawHeaders }) {
  const lines = [`${method} ${url} HTTP/${httpVersion}`];
  for (let i = 0; i < rawHeaders.length; i += 2) {
    if (!UPGRADE_HEADERS.has(rawHeaders[i].toLowerCase())) lines.push(`${rawHeaders[i]}: ${rawHeaders[i + 1]}`);
  }
  return Buffer.from([...lines, "Connection: close", "", ""].join("\r\n"), "latin1");
}

function offersH2c(req) {
  return String(req.headers.upgrade || "").toLowerCase() === "h2c";
}

function declineUpgrade(req, res) {
  for (const name of UPGRADE_HEADERS) delete req.headers[name];
  req.headers.connection = "close";
  res.setHeader("Connection", "close");
}

let warnedAboutMissingCheck = false;

function installedRefusalCheck() {
  const check = globalThis[Symbol.for("regent.refusalBeforeBody")];
  if (!check && !warnedAboutMissingCheck) {
    warnedAboutMissingCheck = true;
    console.warn("[custom-server] large request served before the early access check was installed: its body is taken in before the normal check");
  }
  return check;
}

function isChunked(req) {
  return req.headers["transfer-encoding"] !== undefined;
}

function statesSmallBody(req) {
  return !isChunked(req) && Number(req.headers["content-length"] ?? 0) <= UNCHECKED_BODY_LIMIT;
}

function endsWithinLimit(req) {
  return new Promise((resolve) => {
    const held = Buffer.allocUnsafeSlow(UNCHECKED_BODY_LIMIT);
    let size = 0;
    req.push = (chunk) => {
      const ended = chunk === null;
      if (!ended && size + chunk.length <= held.length) {
        size += chunk.copy(held, size);
        return true;
      }
      delete req.push;
      if (size > 0) req.push(Buffer.from(held.subarray(0, size)));
      resolve(ended);
      return req.push(chunk);
    };
  });
}

async function serveUnlessRefused(req, res, handler) {
  try {
    const arrivedWhole = isChunked(req) && (await endsWithinLimit(req));
    const refusal = arrivedWhole ? null : await installedRefusalCheck()?.(req);
    if (req.destroyed) return;
    if (refusal) await refuseAndDiscardBody(req, res, refusal);
    else await handler(req, res);
  } catch (error) {
    console.error("Failed to serve a large request", error);
    req.socket.destroy();
  }
}

async function refuseAndDiscardBody(req, res, refusal) {
  const answer = Buffer.from(await refusal.arrayBuffer());
  if (!res.socket) await once(res, "socket");
  res.writeHead(refusal.status, {
    ...Object.fromEntries(refusal.headers),
    "content-length": answer.length,
    connection: "close",
  });
  res.flushHeaders();
  res.write(answer);
  const { socket } = req;
  socket.end();
  const closing = setTimeout(() => socket.destroy(), REFUSAL_DELIVERY_MS);
  socket.once("close", () => clearTimeout(closing));
  req.resume();
}

// Wrap Next standalone HTTP server: derive client IP from the TCP socket
// (unspoofable) and strip client-supplied forwarding headers so downstream
// rate-limiting keys on the real peer address instead of attacker-controlled XFF.
http.createServer = (...args) => {
  const handler = args.find((a) => typeof a === "function");
  const rest = args.filter((a) => typeof a !== "function");
  if (!handler) return origCreate(...args);
  const wrapped = (req, res) => {
    if (offersH2c(req)) declineUpgrade(req, res);
    const socketIp = req.socket && req.socket.remoteAddress ? req.socket.remoteAddress : "";
    const xff = req.headers["x-forwarded-for"];
    const xRealIp = req.headers["x-real-ip"];
    // Any forwarding header means a proxy (or tunnel) sits between us and the client, so
    // a loopback socket is the proxy hop, not a local user. nginx's plain proxy_pass adds
    // none of these; login-off is documented as unsafe behind such a proxy.
    const viaProxy = !!(xff || xRealIp) || PROXY_MARKER_HEADERS.some((h) => req.headers[h] !== undefined);
    const ip = resolveClientIp(socketIp, xff, xRealIp);
    delete req.headers["x-9r-real-ip"];
    delete req.headers["x-forwarded-for"];
    delete req.headers["x-9r-via-proxy"];
    delete req.headers["x-9r-peer-token"];
    req.headers["x-9r-real-ip"] = ip;
    req.headers["x-9r-peer-token"] = PEER_TOKEN;
    if (viaProxy) req.headers["x-9r-via-proxy"] = "1";
    return statesSmallBody(req) ? handler(req, res) : serveUnlessRefused(req, res, handler);
  };
  const shouldUpgradeCallback = (req) => !offersH2c(req) && server.listenerCount("upgrade") > 0;
  const server = origCreate({ shouldUpgradeCallback, ...rest[0] }, wrapped);
  server.once("listening", () => {
    startBackgroundTokenRefreshFromCustomServer();
  });
  const origEmit = server.emit;
  // JBR 25 sends h2c upgrades that the HTTP/1.1 server would otherwise close.
  server.emit = function (event, ...eventArgs) {
    const [req, socket, head] = eventArgs;
    if (event !== "upgrade" || !offersH2c(req)) {
      return origEmit.call(this, event, ...eventArgs);
    }

    socket.unshift(Buffer.concat([http1RequestHead(req), head]));
    return origEmit.call(this, "connection", socket);
  };
  return server;
};

module.exports = { __test__: { resolveClientIp, isTrustedProxy } };

if (require.main === module) {
  const standalone = path.join(__dirname, "server.js");
  if (fs.existsSync(standalone)) {
    require(standalone);
  } else {
    // Repo checkout has no standalone build next to us. `next start` builds its HTTP
    // server in-process, so the wrapper above still sanitizes every request.
    const nextBin = require.resolve("next/dist/bin/next");
    process.argv = [process.argv[0], nextBin, "start", ...process.argv.slice(2)];
    require(nextBin);
  }
}
