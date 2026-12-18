import http from "http";
import { isLoopbackOrigin, renderCodexResultPage } from "./callbackPage.js";
import { createSessionStore } from "./oauthSessions.js";

const URL_SAFE_VALUE = /^[A-Za-z0-9._~-]{16,256}$/;
export const isUrlSafeValue = (value) => typeof value === "string" && URL_SAFE_VALUE.test(value);

function sendPage(res, status, success, message) {
  res.writeHead(status, { "Content-Type": "text/html; charset=utf-8" });
  res.end(renderCodexResultPage(success, message));
}

export function createLoopbackSignIn({
  callbackPath,
  ttlMs,
  complete,
  allowLocalhost = false,
  keepOnError = false,
}) {
  const sessions = createSessionStore({ ttlMs });
  let listener = null;

  function stop() {
    if (!listener) return;
    clearTimeout(listener.timeout);
    listener.server.close();
    listener = null;
  }

  function restartIdleTimer() {
    clearTimeout(listener.timeout);
    listener.timeout = setTimeout(stop, ttlMs);
  }

  function callbackUrl(host = "127.0.0.1") {
    return `http://${host}:${listener.port}${callbackPath}`;
  }

  function register({ state, codeVerifier, redirectUri, reconnectConnectionId = null }, extra) {
    if (!listener || !isUrlSafeValue(state) || !isUrlSafeValue(codeVerifier)) return false;
    if (
      redirectUri !== callbackUrl() &&
      !(allowLocalhost && redirectUri === callbackUrl("localhost"))
    )
      return false;
    if (
      reconnectConnectionId != null &&
      (typeof reconnectConnectionId !== "string" || !reconnectConnectionId.trim())
    )
      return false;
    sessions.register(state, { codeVerifier, redirectUri, reconnectConnectionId, ...extra });
    restartIdleTimer();
    return true;
  }

  async function handleCallback(req, res) {
    const { pathname, searchParams } = new URL(req.url, "http://localhost");
    if (pathname !== callbackPath && pathname !== "/callback") {
      res.writeHead(404);
      return res.end("Not found");
    }
    if (!isLoopbackOrigin(req.headers.origin))
      return sendPage(res, 403, false, "Cross-origin callback rejected");
    const state = searchParams.get("state");
    const existing = sessions.get(state);
    if (!existing)
      return sendPage(
        res,
        400,
        false,
        "This sign-in expired or was not started here. Start again.",
      );
    if (existing.status === "done")
      return sendPage(res, 200, true, "Sign-in already completed. You can close this window.");
    const session = sessions.claim(state);
    if (!session) return sendPage(res, 200, false, "This sign-in is already being completed.");
    try {
      const error = searchParams.get("error");
      const code = searchParams.get("code");
      if (error) throw new Error(searchParams.get("error_description") || error);
      if (!code) throw new Error("No authorization code received");
      const location = await complete(session, state, code, searchParams);
      if (location) {
        res.writeHead(302, { Location: location });
        return res.end();
      }
      sendPage(res, 200, true, "You can close this window.");
    } catch (err) {
      Object.assign(session, { status: "error", error: err.message });
      sendPage(res, 200, false, err.message);
    }
    if ((!keepOnError || session.status === "done") && sessions.openCount() === 0) stop();
  }

  function start(port = 0) {
    return new Promise((resolve) => {
      function ready() {
        restartIdleTimer();
        resolve({ success: true, port: listener.port, callbackUrl: callbackUrl() });
      }
      if (listener) return ready();
      const server = http.createServer(handleCallback);
      server.on("error", (err) =>
        resolve({ success: false, reason: err.code === "EADDRINUSE" ? "port_busy" : err.message }),
      );
      server.listen(port, "127.0.0.1", () => {
        listener = { server, port: server.address().port };
        ready();
      });
    });
  }

  return { start, stop, register, sessions };
}
