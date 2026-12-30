import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import { CLAUDE_CLI_VERSION } from "../../open-sse/providers/shared.js";

const published = (version) => vi.fn(async () => Response.json({ version }));

async function freshRelease(pin) {
  vi.stubEnv("CLAUDE_CLI_VERSION", pin);
  vi.resetModules();
  return import("../../open-sse/utils/claudeCliRelease.js");
}

describe("the Claude Code version Regent sends", () => {
  beforeEach(() => vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-11-01T00:00:00Z") }));

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });

  it("stays the bundled one for 10 minutes after a failed lookup", async () => {
    const { getClaudeCliVersion, refreshClaudeCliVersion } = await freshRelease();
    const tooEarly = published("999.0.0");

    await refreshClaudeCliVersion(async () => new Response("nope", { status: 503 }));
    vi.setSystemTime(new Date("2026-11-01T00:09:59Z"));
    await refreshClaudeCliVersion(tooEarly);

    expect(tooEarly).not.toHaveBeenCalled();
    expect(getClaudeCliVersion()).toBe(CLAUDE_CLI_VERSION);

    vi.setSystemTime(new Date("2026-11-01T00:10:00Z"));
    await refreshClaudeCliVersion(published("999.0.0"));
    expect(getClaudeCliVersion()).toBe("999.0.0");
  });

  it("is looked up once for parallel requests and again after 6 hours", async () => {
    const { getClaudeCliVersion, refreshClaudeCliVersion } = await freshRelease();
    const send = published("999.1.2");

    await Promise.all([refreshClaudeCliVersion(send), refreshClaudeCliVersion(send)]);
    vi.setSystemTime(new Date("2026-11-01T05:59:59Z"));
    await refreshClaudeCliVersion(send);

    expect(send).toHaveBeenCalledExactlyOnceWith(
      "https://registry.npmjs.org/@anthropic-ai/claude-code/latest",
      { method: "GET", headers: { Accept: "application/json" }, signal: expect.any(AbortSignal) },
    );
    expect(getClaudeCliVersion()).toBe("999.1.2");

    vi.setSystemTime(new Date("2026-11-01T06:00:00Z"));
    await refreshClaudeCliVersion(async () => Promise.reject(new Error("offline")));
    expect(getClaudeCliVersion()).toBe("999.1.2");
  });

  it("gives up a lookup after 3 seconds", async () => {
    const timeout = vi.spyOn(AbortSignal, "timeout").mockReturnValue(AbortSignal.abort());
    const { getClaudeCliVersion, refreshClaudeCliVersion } = await freshRelease();

    await refreshClaudeCliVersion(async (_url, { signal }) => signal.throwIfAborted());

    expect(timeout).toHaveBeenCalledWith(3000);
    expect(getClaudeCliVersion()).toBe(CLAUDE_CLI_VERSION);
  });

  it.each(["1.0.0", "99.0.0; evil=1", null])(
    "is never older than the bundled one or malformed: npm answers %j",
    async (version) => {
      const { getClaudeCliVersion, refreshClaudeCliVersion } = await freshRelease();

      await refreshClaudeCliVersion(published(version));

      expect(getClaudeCliVersion()).toBe(CLAUDE_CLI_VERSION);
    },
  );

  it.each(["2.1.300", "0.9.1"])("is the pinned %s, without a lookup", async (pin) => {
    const release = await freshRelease(pin);
    const send = published("999.0.0");

    await release.refreshClaudeCliVersion(send);

    expect(send).not.toHaveBeenCalled();
    expect(release.withCurrentClaudeCliVersion({ "User-Agent": "claude-cli/2.1.337 (x)" })).toEqual(
      { "User-Agent": `claude-cli/${pin} (x)` },
    );
  });

  it("is looked up when the pin is no plain version", async () => {
    const { getClaudeCliVersion, refreshClaudeCliVersion } = await freshRelease("latest");

    await refreshClaudeCliVersion(published("999.0.0"));

    expect(getClaudeCliVersion()).toBe("999.0.0");
  });

  it("replaces the one in every form of headers and keeps values that aren't text", async () => {
    const { withCurrentClaudeCliVersion } = await freshRelease("99.1.234");
    const headers = [
      ["user-agent", "claude-cli/1.2.3 (external)"],
      ["x-n", 5],
    ];
    const rewritten = [
      ["user-agent", "claude-cli/99.1.234 (external)"],
      ["x-n", 5],
    ];

    expect(withCurrentClaudeCliVersion(headers)).toEqual(rewritten);
    expect(withCurrentClaudeCliVersion(Object.fromEntries(headers))).toEqual(
      Object.fromEntries(rewritten),
    );
    expect(withCurrentClaudeCliVersion(new Headers(headers)).get("user-agent")).toBe(
      "claude-cli/99.1.234 (external)",
    );
  });
});
