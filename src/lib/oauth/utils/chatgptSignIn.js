import { CHATGPT_FIXED_PORT } from "open-sse/config/chatgpt.js";
import { saveOAuthConnection } from "../connectionWriter.js";
import { createLoopbackSignIn, isUrlSafeValue } from "./loopbackSignIn.js";

const proxy = createLoopbackSignIn({
  callbackPath: "/auth/callback",
  ttlMs: 300000,
  allowLocalhost: true,
  complete: completeCallback,
});
const { sessions } = proxy;
let issuedClientId = "";

export class ChatGptSessionError extends Error {
  constructor(message) {
    super(message);
    this.name = "ChatGptSessionError";
  }
}

export const isIssuedClientId = (value) => typeof value === "string" && /^oaiapp_[A-Za-z0-9_-]+$/.test(value);
export const getChatGptSessionStatus = (state) => sessions.get(state);
export const clearChatGptSession = (state) => sessions.clear(state);
export const stopChatGptProxy = proxy.stop;

export function startChatGptProxy({ port = CHATGPT_FIXED_PORT } = {}) {
  return proxy.start(port);
}

export function getChatGptClientId() {
  return issuedClientId;
}

export function registerChatGptSession({ nonce, clientId = null, ...input }) {
  if (!isUrlSafeValue(nonce) || (clientId != null && !isIssuedClientId(clientId))) return false;
  return proxy.register(input, { nonce, clientId, retried: false });
}

export async function completeChatGptSignIn(state, { code, clientId }) {
  const session = sessions.claim(state);
  if (!session) {
    throw new ChatGptSessionError("This ChatGPT sign-in expired or is already being completed. Start sign-in again.");
  }
  return exchangeSession(session, state, code, clientId);
}

async function exchangeSession(session, state, code, clientId) {
  const attemptClientId = [clientId, session.clientId, issuedClientId].find(isIssuedClientId);
  try {
    const { exchangeTokens } = await import("../providers.js");
    const tokenData = await exchangeTokens("chatgpt", code, session.redirectUri, session.codeVerifier, state, {
      clientId: attemptClientId,
      nonce: session.nonce,
    });
    const verifiedClientId = tokenData.providerSpecificData?.clientId;
    if (!isIssuedClientId(verifiedClientId)) throw new Error("ChatGPT did not return an issued client id");
    const connection = await saveOAuthConnection(
      "chatgpt",
      {
        provider: "chatgpt",
        authType: "oauth",
        ...tokenData,
        expiresAt: tokenData.expiresIn ? new Date(Date.now() + tokenData.expiresIn * 1000).toISOString() : null,
        testStatus: tokenData.isActive === false ? "unavailable" : "active",
      },
      session.reconnectConnectionId,
    );
    issuedClientId = verifiedClientId;
    Object.assign(session, { status: "done", connectionId: connection.id, email: connection.email });
    return connection;
  } catch (err) {
    if (err?.code === "invalid_grant" && !session.retried && attemptClientId) {
      session.retryClientId = attemptClientId;
      sessions.release(session);
    } else {
      Object.assign(session, { status: "error", error: err.message });
    }
    throw err;
  }
}

async function completeCallback(session, state, code, params) {
  try {
    await exchangeSession(session, state, code, params.get("client_id"));
  } catch (err) {
    if (session.status !== "pending") throw err;
    const { generateAuthData } = await import("../providers.js");
    const next = await generateAuthData("chatgpt", session.redirectUri, { clientId: session.retryClientId });
    const authUrl = new URL(next.authUrl);
    authUrl.searchParams.set("state", state);
    Object.assign(session, { codeVerifier: next.codeVerifier, nonce: next.nonce, retried: true });
    return authUrl.toString();
  }
}
