import { describe, it, expect } from "vite-plus/test";
import * as fc from "fast-check";
import {
  slugifyPath,
  toCommandCodeSessionUuid,
  buildCommandCodeHeaders,
} from "../../open-sse/shared/commandCodeHeaders.js";
import { CommandCodeExecutor } from "../../open-sse/executors/commandcode.js";
import { openaiToCommandCodeRequest } from "../../open-sse/translator/request/openai-to-commandcode.js";
import { parseModel } from "../../open-sse/services/model.js";
import { FORMATS } from "../../open-sse/translator/formats.js";
import { translateRequest } from "../../open-sse/translator/index.js";
import "../translator/registerAll.js";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

describe("slugifyPath", () => {
  it("produces lowercase, trimmed, idempotent slugs for arbitrary path strings", async () => {
    await fc.assert(
      fc.property(fc.string({ maxLength: 60 }), (input) => {
        const slug = slugifyPath(input);
        expect(slug).toBe(slug.toLowerCase());
        expect(slug.startsWith("-")).toBe(false);
        expect(slug.endsWith("-")).toBe(false);
        expect(slugifyPath(slug)).toBe(slug);
      }),
    );
  });

  it.each([
    ["/home/bertho/proyek-web", "home-bertho-proyek-web"],
    ["/home/user/Proyek Saya (2026)", "home-user-proyek-saya-2026"],
    ["útflækur", "utflaekur"],
    ["C:\\DEKSTOP\\9router", "c-dekstop-9router"],
    ["/home/u/MyProject", "home-u-my-project"],
    ["Déjà Vu!", "deja-vu"],
    ["I ♥ Dogs & Cats", "i-love-dogs-and-cats"],
  ])("transliterates %j to %j", (input, expected) => {
    expect(slugifyPath(input)).toBe(expected);
  });
});

describe("Command Code session headers and continuity", () => {
  it("derives deterministic UUID v4 per session and random UUID without one", () => {
    const a = toCommandCodeSessionUuid("session-abc");
    expect(a).toMatch(UUID_RE);
    expect(toCommandCodeSessionUuid("session-abc")).toBe(a);
    expect(toCommandCodeSessionUuid("session-xyz")).not.toBe(a);
    expect(toCommandCodeSessionUuid(null)).toMatch(UUID_RE);
    expect(toCommandCodeSessionUuid(null)).not.toBe(toCommandCodeSessionUuid(null));
  });

  it("emits CLI auth headers without opencode-branded session headers", () => {
    const h = buildCommandCodeHeaders({
      apiKey: "user_test",
      sessionId: "sid-1",
      accept: "text/event-stream",
    });
    expect(h["User-Agent"]).toBe("cli");
    expect(h["x-command-code-version"]).toBe("1.96.1");
    expect(h["x-session-id"]).toBe("sid-1");
    expect(h["Authorization"]).toBe("Bearer user_test");
    expect(h["Accept"]).toBe("text/event-stream");
    const keys = Object.keys(buildCommandCodeHeaders({ apiKey: "k" })).map((k) => k.toLowerCase());
    expect(keys.some((k) => k.startsWith("x-opencode"))).toBe(false);
    expect(keys).not.toContain("x-session-affinity");
  });

  it("keeps threadId stable for a captured session and mirrors it into x-session-id", () => {
    const body = { messages: [{ role: "user", content: "hi" }] };
    const creds = { _clientSessionId: "conv-1" };
    const a = openaiToCommandCodeRequest("m", body, true, creds);
    const b = openaiToCommandCodeRequest("m", body, true, creds);
    expect(a.threadId).toMatch(UUID_RE);
    expect(b.threadId).toBe(a.threadId);

    const headers = new CommandCodeExecutor().buildHeaders(
      { apiKey: "user_test" },
      true,
      "",
      "m",
      a,
    );
    expect(headers["x-session-id"]).toBe(a.threadId);
    expect(headers["Accept"]).toBe("text/event-stream");
  });
});

describe("Command Code model routing", () => {
  it.each(["moonshotai/Kimi-K3.1-Pro", "google/gemini-4-carbon", "claude-fable-5-2"])(
    "routes cmc/%s to commandcode wire without rewriting the model id",
    (modelId) => {
      expect(parseModel(`cmc/${modelId}`)).toMatchObject({
        provider: "commandcode",
        model: modelId,
      });
      const out = translateRequest(
        FORMATS.OPENAI,
        FORMATS.COMMANDCODE,
        modelId,
        { model: modelId, messages: [{ role: "user", content: "hi" }] },
        true,
        null,
        "cmc",
      );
      expect(out.params.model).toBe(modelId);
    },
  );
});
