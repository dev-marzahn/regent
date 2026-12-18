import { describe, expect, it } from "vite-plus/test";
import { PROVIDERS } from "../../open-sse/config/providers.js";
import { getExecutor } from "../../open-sse/executors/index.js";

const REQUIRED = [
  "X-Request-ID",
  "X-Conversation-ID",
  "X-Conversation-Request-ID",
  "X-Conversation-Message-ID",
];

const CREDS = { accessToken: "TESTTOKEN", apiKey: null };

function buildHeaders(id) {
  return getExecutor(id).buildHeaders(
    CREDS,
    true,
    PROVIDERS[id].baseUrl,
    "deepseek-v4.1-flash",
    {},
  );
}

describe("codebuddy channel headers", () => {
  it.each(["codebuddy-intl", "codebuddy-cn"])(
    "%s sends fresh plugin request/conversation ids and bearer auth per request",
    (id) => {
      const a = buildHeaders(id);
      const b = buildHeaders(id);
      for (const key of REQUIRED) {
        expect(typeof a[key], `${id} must send ${key}`).toBe("string");
        expect(a[key].length).toBeGreaterThan(0);
      }
      expect(a["X-Request-ID"]).toBe(a["X-Conversation-Request-ID"]);
      expect(a["X-Conversation-ID"]).not.toBe(a["X-Conversation-Message-ID"]);
      expect(a.Authorization).toBe("Bearer TESTTOKEN");
      expect(a["X-Request-ID"]).not.toBe(b["X-Request-ID"]);
      expect(a["X-Conversation-ID"]).not.toBe(b["X-Conversation-ID"]);
    },
  );
});
