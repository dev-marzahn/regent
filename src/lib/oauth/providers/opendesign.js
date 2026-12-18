import { randomBytes } from "node:crypto";
import { createSessionStore } from "../utils/oauthSessions.js";

const API_BASE = "https://amr-api.open-design.ai/api/v1";
const USER_AGENT = "open-design-cli/1.0.0";
const REQUEST_TIMEOUT_MS = 20_000;
const TRANSIENT_STATUS = new Set([502, 503, 504, 520, 521, 522, 523, 524]);
const REQUEST_ATTEMPTS = 3;
const RETRY_DELAY_MS = 500;
const DENIED_STATUS = new Set(["expired", "canceled", "cancelled", "denied", "rejected"]);
const DEVICE_HANDLE_TTL_MS = 15 * 60 * 1000;
const DECLINED_DESCRIPTION = "The sign-in was declined.";
const EXPIRED_DESCRIPTION = "The sign-in expired. Start again.";

const devices = createSessionStore({ ttlMs: DEVICE_HANDLE_TTL_MS });

class RedirectRefusedError extends Error {
  constructor() {
    super("OpenDesign answered with a redirect; refusing to follow it");
    this.name = "RedirectRefusedError";
  }
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function textOf(value) {
  return typeof value === "string" && value.trim() ? value.trim() : undefined;
}

async function requestOnce(url, options = {}) {
  const headers = {
    accept: "application/json",
    "user-agent": USER_AGENT,
    ...(options.body === undefined ? {} : { "content-type": "application/json" }),
    ...(options.headers || {}),
  };
  const response = await fetch(url, {
    method: options.method || "GET",
    headers,
    ...(options.body === undefined ? {} : { body: JSON.stringify(options.body) }),
    redirect: "manual",
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  });
  if (response.status >= 300 && response.status < 400) throw new RedirectRefusedError();
  const text = await response.text().catch(() => "");
  let body = null;
  if (text) {
    try {
      body = JSON.parse(text);
    } catch {
      body = { text };
    }
  }
  return { ok: response.ok, status: response.status, body };
}

async function requestJson(url, options = {}) {
  for (let attempt = 0; ; attempt += 1) {
    let answer;
    try {
      answer = await requestOnce(url, options);
    } catch (error) {
      if (error instanceof RedirectRefusedError || attempt + 1 >= REQUEST_ATTEMPTS) throw error;
      await sleep(RETRY_DELAY_MS * (attempt + 1));
      continue;
    }
    if (!TRANSIENT_STATUS.has(answer.status) || attempt + 1 >= REQUEST_ATTEMPTS) {
      return answer;
    }
    await sleep(RETRY_DELAY_MS * (attempt + 1));
  }
}

function secondsUntil(iso) {
  const until = Date.parse(iso || "");
  if (!Number.isFinite(until)) return undefined;
  return Math.max(1, Math.round((until - Date.now()) / 1000));
}
function runtimeKeyOf(data) {
  return textOf(data?.runtimeKey)
    || textOf(data?.apiKey)
    || textOf(data?.api_key)
    || textOf(data?.access_token)
    || textOf(data?.accessToken);
}

async function resolveWorkspaceId(controlKey) {
  try {
    const current = await requestJson(`${API_BASE}/workspaces/current`, {
      headers: { authorization: `Bearer ${controlKey}` },
    });
    if (current.ok) {
      const id = textOf(current.body?.activeWorkspaceId) || textOf(current.body?.workspaceId);
      if (id) return id;
    }
  } catch {
  }

  try {
    const list = await requestJson(`${API_BASE}/workspaces`, {
      headers: { authorization: `Bearer ${controlKey}` },
    });
    if (!list.ok) return undefined;
    const ids = (Array.isArray(list.body?.items) ? list.body.items : [])
      .map((item) => textOf(item?.workspaceId))
      .filter(Boolean);
    return ids.length === 1 ? ids[0] : undefined;
  } catch {
    return undefined;
  }
}

const opendesign = {
  config: {
    apiBase: API_BASE,
    userAgent: USER_AGENT,
  },
  flowType: "device_code",

  requestDeviceCode: async () => {
    const started = await requestJson(`${API_BASE}/cli/device-authorizations`, {
      method: "POST",
      body: {
        cliVersion: "regent",
        host: process.env.HOSTNAME || "regent",
        profile: "prod",
      },
    });
    if (!started.ok) {
      throw new Error(`OpenDesign sign-in failed (HTTP ${started.status})`);
    }

    const deviceId = textOf(started.body?.deviceId);
    const deviceSecret = textOf(started.body?.deviceSecret);
    const activationUrl = textOf(started.body?.activationUrl);
    if (!deviceId || !deviceSecret || !activationUrl) {
      throw new Error("OpenDesign sign-in response is missing device credentials");
    }

    const handle = randomBytes(24).toString("base64url");
    devices.register(handle, { deviceId, deviceSecret });

    const pollSeconds = Number(started.body?.pollIntervalSeconds);
    return {
      device_code: handle,
      user_code: textOf(started.body?.userCode),
      verification_uri: activationUrl,
      verification_uri_complete: activationUrl,
      expires_in: secondsUntil(started.body?.expiresAt) || 600,
      interval: Number.isFinite(pollSeconds) && pollSeconds > 0 ? pollSeconds : 2,
    };
  },

  pollToken: async (config, handle) => {
    const device = devices.get(handle);
    if (!device) {
      return { ok: false, fatal: true, data: { error: "unknown_device" } };
    }

    let answer;
    try {
      answer = await requestJson(
        `${API_BASE}/cli/device-authorizations/${encodeURIComponent(device.deviceId)}/token`,
        { method: "POST", body: { deviceSecret: device.deviceSecret } },
      );
    } catch (error) {
      if (error instanceof RedirectRefusedError) {
        devices.clear(handle);
        return { ok: false, fatal: true, data: { error: "unexpected_redirect" } };
      }
      return { ok: true, data: { error: "authorization_pending" } };
    }

    const status = String(answer.body?.status || "").toLowerCase();
    const controlKey = textOf(answer.body?.controlKey);
    const runtimeKey = runtimeKeyOf(answer.body);

    if (answer.ok && runtimeKey) {
      devices.clear(handle);
      return {
        ok: true,
        data: {
          access_token: runtimeKey,
          controlKey: controlKey || null,
          _userEmail: textOf(answer.body?.user?.email) || null,
        },
      };
    }
    if (answer.ok && controlKey) {
      devices.clear(handle);
      return { ok: false, fatal: true, data: { error: "no_runtime_key" } };
    }

    if (answer.status === 401 || answer.status === 404 || answer.status === 410 || DENIED_STATUS.has(status)) {
      devices.clear(handle);
      const denied = status === "denied" || status === "rejected";
      return {
        ok: false,
        data: {
          error: denied ? "access_denied" : "expired_token",
          error_description: denied ? DECLINED_DESCRIPTION : EXPIRED_DESCRIPTION,
        },
      };
    }
    return { ok: true, data: { error: "authorization_pending" } };
  },

  postExchange: async (tokens) => {
    if (!tokens?.controlKey) return null;
    const workspaceId = await resolveWorkspaceId(tokens.controlKey);
    return workspaceId ? { workspaceId } : null;
  },

  mapTokens: (tokens, extra) => ({
    accessToken: tokens.access_token,
    refreshToken: null,
    email: tokens._userEmail || null,
    providerSpecificData: {
      authMethod: "oauth",
      opendesignControlKey: tokens.controlKey || null,
      opendesignWorkspaceId: (tokens.controlKey && extra?.workspaceId) || null,
    },
  }),
};

export default opendesign;
