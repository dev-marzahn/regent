import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import fs from "fs/promises";
import os from "os";
import path from "path";

vi.mock("next/server", () => ({
  NextResponse: { json: (body, init = {}) => Response.json(body, { status: init.status || 200 }) },
}));
vi.mock("../../src/app/api/cli-tools/resolveApiKey.js", () => ({
  resolveCliApiKey: async (key) => key || "",
}));

const { POST, DELETE } = await import("../../src/app/api/cli-tools/claude-settings/route.js");

const USER_HEADER = "x-team: blue";
const originalHome = process.env.HOME;
let home;

const settingsFile = () => path.join(home, ".claude", "settings.json");
const readSettings = async () => JSON.parse(await fs.readFile(settingsFile(), "utf-8"));
const writeSettings = async (settings) => {
  await fs.mkdir(path.dirname(settingsFile()), { recursive: true });
  await fs.writeFile(settingsFile(), JSON.stringify(settings));
};
const post = (body) =>
  POST(new Request("http://localhost/api/cli-tools/claude-settings", {
    method: "POST",
    body: JSON.stringify({ env: { ANTHROPIC_BASE_URL: "http://localhost:20128" }, ...body }),
  }));

describe("Claude Code compaction model settings", () => {
  beforeEach(async () => {
    home = await fs.mkdtemp(path.join(os.tmpdir(), "claude-compact-"));
    process.env.HOME = home;
    await writeSettings({
      precomputeCompactionEnabled: true,
      env: { ANTHROPIC_CUSTOM_HEADERS: USER_HEADER, CLAUDE_CODE_GATEWAY_HINT_HEADERS: "0" },
    });
  });

  afterEach(async () => {
    process.env.HOME = originalHome;
    await fs.rm(home, { recursive: true, force: true });
  });

  it("adds the compaction header next to the user's own headers", async () => {
    expect((await post({ compactModel: " openai/gpt-5-mini " })).status).toBe(200);
    const settings = await readSettings();
    expect(settings.env.ANTHROPIC_CUSTOM_HEADERS).toBe(`${USER_HEADER}\nx-regent-compact-model: openai/gpt-5-mini`);
    expect(settings.env.CLAUDE_CODE_GATEWAY_HINT_HEADERS).toBe("1");
    expect(settings.precomputeCompactionEnabled).toBe(false);
  });

  it("replaces the compaction model without stacking headers or losing what it restores", async () => {
    await post({ compactModel: "openai/a" });
    await post({ compactModel: "openai/b" });
    const settings = await readSettings();
    expect(settings.env.ANTHROPIC_CUSTOM_HEADERS).toBe(`${USER_HEADER}\nx-regent-compact-model: openai/b`);
    expect(settings._regentCompactRestore).toEqual({ hints: "0", precompute: true });
  });

  it("restores the user's settings when the compaction model is cleared", async () => {
    await post({ compactModel: "openai/a" });
    await post({ compactModel: "" });
    const settings = await readSettings();
    expect(settings.env.ANTHROPIC_CUSTOM_HEADERS).toBe(USER_HEADER);
    expect(settings.env.CLAUDE_CODE_GATEWAY_HINT_HEADERS).toBe("0");
    expect(settings.precomputeCompactionEnabled).toBe(true);
    expect(settings).not.toHaveProperty("_regentCompactRestore");
  });

  it("leaves the compaction setting alone when the request does not name one", async () => {
    await post({ compactModel: "openai/a" });
    await post({});
    expect((await readSettings()).env.ANTHROPIC_CUSTOM_HEADERS).toContain("x-regent-compact-model: openai/a");
  });

  it("removes only the compaction header on reset", async () => {
    await post({ compactModel: "openai/a" });
    expect((await DELETE(new Request("http://localhost/"))).status).toBe(200);
    const settings = await readSettings();
    expect(settings.env).toEqual({ ANTHROPIC_CUSTOM_HEADERS: USER_HEADER, CLAUDE_CODE_GATEWAY_HINT_HEADERS: "0" });
    expect(settings.precomputeCompactionEnabled).toBe(true);
  });

  it.each([
    ["a header list", "openai/a, x-other: 1"],
    ["a line break", "openai/a\nx-other: 1"],
    ["only a context marker", "[1m]"],
    ["a non-string", 42],
  ])("rejects a compaction model with %s", async (_name, compactModel) => {
    const response = await post({ compactModel });
    expect(response.status).toBe(400);
    expect((await readSettings()).env.ANTHROPIC_CUSTOM_HEADERS).toBe(USER_HEADER);
  });
});
