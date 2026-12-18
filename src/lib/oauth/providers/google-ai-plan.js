import { randomBytes } from "crypto";
import { GOOGLE_AI_PLAN_CONFIG } from "../constants/oauth.js";
import { createSessionStore } from "../utils/oauthSessions.js";
import { generateDpopKey } from "open-sse/utils/dpop.js";
import { exchangeGoogleAiPlanCode, refreshGoogleAiPlanToken } from "open-sse/services/googleAiPlanAuth.js";
import { GOOGLE_AI_PLAN_QUOTA_SCOPE } from "open-sse/providers/registry/google-ai-plan.js";

const GOOGLE_ISSUERS = new Set(["https://accounts.google.com", "accounts.google.com"]);
const ID_TOKEN_SKEW_S = 60;
const SIGN_IN_TTL_MS = 10 * 60 * 1000;
const signIns = createSessionStore({ ttlMs: SIGN_IN_TTL_MS });
const reconsents = createSessionStore({ ttlMs: SIGN_IN_TTL_MS });

function rejectReconsent(state, email) {
  reconsents.register(state, { email });
}

export function hasPendingReconsent(state) {
  return Boolean(reconsents.get(state));
}

function verifyIdToken(idToken, clientId, nonce) {
  let claims;
  try {
    claims = JSON.parse(Buffer.from(String(idToken).split(".")[1] || "", "base64url").toString("utf8"));
  } catch {
    claims = null;
  }
  const valid = claims
    && GOOGLE_ISSUERS.has(claims.iss)
    && claims.aud === clientId
    && typeof claims.exp === "number" && claims.exp + ID_TOKEN_SKEW_S >= Date.now() / 1000
    && claims.nonce === nonce
    && typeof claims.sub === "string" && claims.sub;
  if (!valid) throw new Error("Google returned an unexpected identity. Sign in again.");
  return { sub: claims.sub, email: typeof claims.email === "string" ? claims.email : null };
}

const googleAiPlan = {
  config: GOOGLE_AI_PLAN_CONFIG,
  flowType: "authorization_code_pkce",
  buildAuthUrl: (config, redirectUri, state, codeChallenge, meta = {}) => {
    const nonce = randomBytes(32).toString("base64url");
    signIns.register(state, { nonce });
    const retry = reconsents.consume(meta.retryState);
    const forceConsent = Boolean(retry) || meta.forceConsent === "1" || meta.forceConsent === true;
    const params = new URLSearchParams({
      client_id: config.clientId,
      redirect_uri: redirectUri,
      response_type: "code",
      scope: config.scopes.join(" "),
      access_type: "offline",
      code_challenge: codeChallenge,
      code_challenge_method: "S256",
      state,
      nonce,
    });
    if (forceConsent) {
      params.set("prompt", "consent");
      if (retry?.email) params.set("login_hint", retry.email);
    }
    return `${config.authorizeUrl}?${params.toString()}`;
  },
  exchangeToken: async (config, code, redirectUri, codeVerifier, state) => {
    const signIn = signIns.consume(state);
    if (!signIn) throw new Error("Google sign-in expired or was already used. Sign in again.");
    const key = await generateDpopKey();
    const tokens = await exchangeGoogleAiPlanCode({ code, codeVerifier, redirectUri, key });

    if (!tokens.id_token) throw new Error("Google didn't return the expected tokens. Sign in again.");
    const identity = verifyIdToken(tokens.id_token, config.clientId, signIn.nonce);

    if (!tokens.refresh_token) {
      rejectReconsent(state, identity.email);
      throw new Error("Google didn't return a refresh token. Sign in again and approve access.");
    }
    if (!String(tokens.scope || "").split(" ").includes(GOOGLE_AI_PLAN_QUOTA_SCOPE)) {
      rejectReconsent(state, identity.email);
      throw new Error("Google didn't grant access to your Google AI plan. Sign in again and approve access.");
    }
    const refreshed = await refreshGoogleAiPlanToken({
      refreshToken: tokens.refresh_token,
      providerSpecificData: { dpopJwk: key },
    });
    if (!refreshed?.accessToken) throw new Error("Google sign-in check failed (token refresh). Sign in again.");

    return {
      access_token: refreshed.accessToken,
      refresh_token: refreshed.refreshToken,
      expires_in: refreshed.expiresIn,
      scope: tokens.scope,
      email: identity.email,
      sub: identity.sub,
      dpopJwk: key,
      dpopNonce: refreshed.providerSpecificData?.dpopNonce || null,
      refreshExpiresAt: typeof tokens.refresh_token_expires_in === "number"
        ? new Date(Date.now() + tokens.refresh_token_expires_in * 1000).toISOString()
        : null,
    };
  },
  mapTokens: (tokens) => ({
    accessToken: tokens.access_token,
    refreshToken: tokens.refresh_token,
    expiresIn: tokens.expires_in,
    scope: tokens.scope,
    email: tokens.email,
    providerSpecificData: {
      sub: tokens.sub,
      dpopJwk: tokens.dpopJwk,
      ...(tokens.dpopNonce ? { dpopNonce: tokens.dpopNonce } : {}),
      ...(tokens.refreshExpiresAt ? { refreshExpiresAt: tokens.refreshExpiresAt } : {}),
    },
  }),
};

export default googleAiPlan;
