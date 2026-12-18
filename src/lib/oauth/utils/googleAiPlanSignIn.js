import { saveOAuthConnection } from "../connectionWriter.js";
import { hasPendingReconsent } from "../providers/google-ai-plan.js";
import { createLoopbackSignIn } from "./loopbackSignIn.js";

const proxy = createLoopbackSignIn({
  callbackPath: "/oauth2callback",
  ttlMs: 600000,
  keepOnError: true,
  complete: completeSignIn,
});

export const stopGoogleAiPlanProxy = proxy.stop;
export const clearGoogleAiPlanSession = (state) => proxy.sessions.clear(state);

export function startGoogleAiPlanProxy() {
  return proxy.start();
}

export function registerGoogleAiPlanSession(input) {
  return proxy.register(input);
}

export function getGoogleAiPlanSessionStatus(state) {
  const session = proxy.sessions.get(state);
  if (!session) return null;
  if (session.status === "error" && hasPendingReconsent(state)) return { ...session, retryState: state };
  return session;
}

async function completeSignIn(session, state, code) {
  const { exchangeTokens } = await import("../providers.js");
  const tokenData = await exchangeTokens("google-ai-plan", code, session.redirectUri, session.codeVerifier, state);
  const connection = await saveOAuthConnection(
    "google-ai-plan",
    {
      provider: "google-ai-plan",
      authType: "oauth",
      ...tokenData,
      expiresAt: tokenData.expiresIn ? new Date(Date.now() + tokenData.expiresIn * 1000).toISOString() : null,
      testStatus: "active",
    },
    session.reconnectConnectionId,
  );
  Object.assign(session, { status: "done", connectionId: connection.id, email: connection.email });
}
