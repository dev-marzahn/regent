import http from "http";
import tls from "tls";

const TUNNEL_TIMEOUT_MS = 15_000;

function proxyBasicAuthorization(proxyUrl) {
  const parsed = new URL(proxyUrl);
  if (!parsed.username && !parsed.password) return null;
  const user = decodeURIComponent(parsed.username);
  const pass = decodeURIComponent(parsed.password);
  return `Basic ${Buffer.from(`${user}:${pass}`).toString("base64")}`;
}

export function connectTlsThroughHttpProxy(targetHost, proxyUrl, signal, tlsOptions = null) {
  const proxy = new URL(proxyUrl);
  if (proxy.protocol !== "http:") {
    return Promise.reject(new Error("CONNECT proxy must be an HTTP proxy"));
  }
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new Error("Request aborted"));
      return;
    }
    const headers = { Host: `${targetHost}:443` };
    const authorization = proxyBasicAuthorization(proxyUrl);
    if (authorization) headers["Proxy-Authorization"] = authorization;
    const req = http.request({
      host: proxy.hostname,
      port: proxy.port || 80,
      method: "CONNECT",
      path: `${targetHost}:443`,
      headers,
    });
    let settled = false;
    const finish = (error, socket) => {
      if (settled) {
        socket?.destroy();
        return;
      }
      settled = true;
      signal?.removeEventListener("abort", onAbort);
      if (error) reject(error);
      else resolve(socket);
    };
    const fail = (error) => {
      req.destroy();
      finish(error);
    };
    const onAbort = () => fail(new Error("Request aborted"));
    signal?.addEventListener("abort", onAbort, { once: true });
    req.setTimeout(TUNNEL_TIMEOUT_MS, () => fail(new Error("proxy CONNECT timed out")));
    req.once("error", fail);
    req.once("connect", (res, socket, head) => {
      req.setTimeout(0);
      req.off("error", fail);
      if (res.statusCode !== 200) {
        socket.destroy();
        fail(new Error(`proxy CONNECT failed: ${res.statusCode}`));
        return;
      }
      if (head?.length) socket.unshift(head);
      const tlsSocket = tls.connect({
        socket,
        servername: targetHost,
        ALPNProtocols: ["h2"],
        ...(tlsOptions?.ca ? { ca: tlsOptions.ca } : {}),
      });
      const handshakeTimer = setTimeout(() => {
        tlsSocket.destroy();
        fail(new Error("proxy TLS handshake timed out"));
      }, TUNNEL_TIMEOUT_MS);
      const onTlsError = (error) => {
        clearTimeout(handshakeTimer);
        tlsSocket.destroy();
        fail(error);
      };
      tlsSocket.once("error", onTlsError);
      tlsSocket.once("secureConnect", () => {
        clearTimeout(handshakeTimer);
        tlsSocket.off("error", onTlsError);
        if (tlsSocket.alpnProtocol !== "h2") {
          tlsSocket.destroy();
          fail(new Error("proxy tunnel did not negotiate HTTP/2"));
          return;
        }
        finish(null, tlsSocket);
      });
    });
    req.end();
  });
}
