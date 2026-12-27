import { beforeEach, describe, it, expect, vi } from "vite-plus/test";
import { getProviderConnections, getProviderConnectionById } from "@/lib/db/index.js";
import { GET as usageGET } from "@/app/api/usage/[connectionId]/route.js";
import { buildHttpQuotaWindows, buildHubUsageBody } from "@/app/v0/management/hubQuotas.js";
import { GET, POST } from "@/app/v0/management/[endpoint]/route.js";

vi.mock("@/lib/db/index.js", () => ({ getProviderConnections: vi.fn(), getProviderConnectionById: vi.fn() }));
vi.mock("@/app/api/usage/[connectionId]/route.js", () => ({ GET: vi.fn() }));

const KEY = "test-mgmt-key";
const mockConnections = (byProvider) =>
  getProviderConnections.mockImplementation(async ({ provider }) => byProvider[provider] ?? []);
const req = (method, endpoint, { key = KEY, body } = {}) => [
  new Request(`http://localhost/v0/management/${endpoint}`, {
    method,
    headers: key ? { authorization: `Bearer ${key}` } : {},
    ...(body && { body: JSON.stringify(body) }),
  }),
  { params: Promise.resolve({ endpoint }) },
];

describe("v0 management hub", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    process.env.REGENT_MANAGEMENT_KEY = KEY;
  });

  it("rejects a missing or wrong key", async () => {
    expect((await GET(...req("GET", "auth-files", { key: null }))).status).toBe(401);
    expect((await GET(...req("GET", "usage", { key: null }))).status).toBe(401);
    expect((await GET(...req("GET", "usage", { key: "nope" }))).status).toBe(401);
    expect((await POST(...req("POST", "api-call", { key: "nope", body: {} }))).status).toBe(401);
    delete process.env.REGENT_MANAGEMENT_KEY;
    expect((await GET(...req("GET", "auth-files"))).status).toBe(401);
    expect((await GET(...req("GET", "usage"))).status).toBe(401);
  });

  it("returns 404 for unknown endpoints", async () => {
    expect((await GET(...req("GET", "unknown"))).status).toBe(404);
    expect((await POST(...req("POST", "unknown", { body: {} }))).status).toBe(404);
  });

  it("lists Kiro, Claude Code, Antigravity, and Codex accounts as claude auth files, prefixed by provider", async () => {
    mockConnections({
      kiro: [
        { id: "k1", name: "a@b.c (google)", email: "a@b.c", isActive: true },
        { id: "k2", email: "a@b.c", isActive: false },
        { id: "k3", authType: "api_key", isActive: true },
        { id: "k4", authType: "oauth", isActive: true },
      ],
      claude: [{ id: "c1", email: "max@example.com", authType: "oauth", isActive: true }],
      antigravity: [{ id: "ag1", email: "dev@gmail.com", authType: "oauth", isActive: true }],
      codex: [
        { id: "cx1", name: "work", email: "work@openai.com", authType: "oauth", isActive: true },
        { id: "cx2", email: "paused@openai.com", authType: "oauth", isActive: false },
      ],
    });
    const res = await GET(...req("GET", "auth-files"));
    const file = (id, email, disabled) => ({ id, auth_index: id, provider: "claude", email, disabled });
    expect(await res.json()).toEqual({
      files: [
        file("k1", "Kiro · a@b.c (google)", false),
        file("k2", "Kiro · a@b.c", true),
        file("k3", "Kiro · API Key", false),
        file("k4", "Kiro · OAuth Account", false),
        file("c1", "Claude · max@example.com", false),
        file("ag1", "Antigravity · dev@gmail.com", false),
        file("cx1", "Codex · work", false),
        file("cx2", "Codex · paused@openai.com", true),
      ],
    });
    expect(getProviderConnections).toHaveBeenCalledTimes(4);
  });

  it("answers api-call locally with a JSON-string body", async () => {
    getProviderConnectionById.mockResolvedValue({ id: "k1", provider: "kiro" });
    usageGET.mockResolvedValue(
      Response.json({
        quotas: {
          credit_freetrial: { used: 1, total: 50, resetAt: null },
          credit: { used: 42, total: 100, resetAt: "2026-12-01T00:00:00.000Z" },
        },
      }),
    );
    const res = await POST(...req("POST", "api-call", { body: { auth_index: "k1", method: "GET", url: "https://api.anthropic.com/api/oauth/usage" } }));
    const out = await res.json();
    expect(out.status_code).toBe(200);
    expect(typeof out.body).toBe("string");
    expect(JSON.parse(out.body)).toEqual({
      five_hour: null,
      seven_day: { utilization: 42, resets_at: "2026-12-01T00:00:00.000Z" },
    });
  });

  describe.each([
    ["turned-off", false],
    ["routing", true],
  ])("api-call for a %s account whose usage read fails", (_state, isActive) => {
    it.each([
      ["kiro", "Kiro", 200, { message: "internal: secret-xyz", quotas: {} }],
      ["claude", "Claude", 200, { message: "Unable to fetch usage: secret-xyz" }],
      ["antigravity", "Antigravity", 500, { error: "upstream said secret-xyz" }],
      [
        "codex",
        "Codex",
        401,
        {
          error: "Credential refresh failed: secret-xyz",
          quotas: { session: { used: 1, total: 100, resetAt: null } },
        },
      ],
    ])("answers %s without the upstream error text", async (provider, name, status, usage) => {
      getProviderConnectionById.mockResolvedValue({ id: "a1", provider, isActive });
      usageGET.mockResolvedValue(Response.json(usage, { status }));
      const out = await (
        await POST(...req("POST", "api-call", { body: { auth_index: "a1" } }))
      ).json();
      expect(out).toEqual({
        status_code: 502,
        body: JSON.stringify({ error: `${name} usage unavailable` }),
      });
    });
  });

  it.each(["openrouter", "toString", "constructor"])(
    "refuses accounts of other providers (%s)",
    async (provider) => {
      getProviderConnectionById.mockResolvedValue({ id: "o1", provider });
      const out = await (
        await POST(...req("POST", "api-call", { body: { auth_index: "o1" } }))
      ).json();
      expect(out.status_code).toBe(502);
      expect(usageGET).not.toHaveBeenCalled();
    },
  );

  it.each([
    ["kiro", "credit"],
    ["claude", "weekly (7d)"],
    ["antigravity", "gemini_weekly"],
    ["codex", "weekly"],
  ])("answers a turned-off %s account's limits like a routing account's", async (provider, quota) => {
    const resetAt = "2026-12-14T00:00:00.000Z";
    usageGET.mockImplementation(async () =>
      Response.json({ quotas: { [quota]: { used: 44, total: 100, resetAt } } }),
    );
    const answersFor = async (isActive) => {
      const connection = { id: "a1", provider, email: "a@example.com", isActive };
      mockConnections({ [provider]: [connection] });
      getProviderConnectionById.mockResolvedValue(connection);
      const usage = await (await GET(...req("GET", "usage"))).json();
      const apiCall = await (
        await POST(...req("POST", "api-call", { body: { auth_index: "a1" } }))
      ).json();
      return { usage, apiCall };
    };

    const turnedOff = await answersFor(false);
    expect(turnedOff.usage.accounts[0].windows).toMatchObject([
      { usedPercent: 44, resetsAt: resetAt },
    ]);
    expect(turnedOff.apiCall.status_code).toBe(200);
    expect(JSON.parse(turnedOff.apiCall.body).seven_day).toEqual({
      utilization: 44,
      resets_at: resetAt,
    });
    expect(turnedOff).toEqual(await answersFor(true));
  });

  it("returns T3 http quota source accounts for Kiro, Claude, Antigravity, and Codex without leaking secrets", async () => {
    mockConnections({
      kiro: [
        {
          id: "k1",
          name: "a@b.c (google)",
          email: "a@b.c",
          isActive: true,
          accessToken: "secret-kiro-token",
          apiKey: "secret-kiro-key",
        },
      ],
      claude: [
        {
          id: "c1",
          email: "max@example.com",
          authType: "oauth",
          isActive: true,
          refreshToken: "secret-claude-refresh",
        },
      ],
      antigravity: [
        {
          id: "ag1",
          email: "dev@gmail.com",
          authType: "oauth",
          isActive: true,
          accessToken: "secret-ag-token",
        },
      ],
      codex: [
        {
          id: "cx1",
          name: "plus",
          email: "dev@openai.com",
          authType: "oauth",
          isActive: true,
          accessToken: "secret-codex-token",
          refreshToken: "secret-codex-refresh",
        },
      ],
    });

    usageGET.mockImplementation(async (_req, { params }) => {
      const { connectionId } = await params;
      if (connectionId === "k1") {
        return Response.json({
          quotas: {
            credit_freetrial: { used: 1, total: 50, resetAt: null },
            credit: { used: 42, total: 100, resetAt: "2026-12-01T00:00:00.000Z" },
          },
        });
      }
      if (connectionId === "c1") {
        return Response.json({
          quotas: {
            "session (5h)": { used: 12, total: 100, resetAt: "2026-11-20T08:00:00.000Z" },
            "weekly (7d)": { used: 40, total: 100, resetAt: "2026-11-25T00:00:00.000Z" },
            "weekly sonnet (7d)": { used: 55, total: 100, resetAt: null },
          },
        });
      }
      if (connectionId === "ag1") {
        return Response.json({
          quotas: {
            gemini_session: { used: 100, total: 1000, resetAt: "2026-12-03T18:00:00.000Z", remainingPercentage: 90 },
            gemini_weekly: { used: 250, total: 1000, resetAt: "2026-12-10T00:00:00.000Z", remainingPercentage: 75 },
            claude_gpt_weekly: { used: 807, total: 1000, resetAt: "2026-12-08T12:00:00.000Z", remainingPercentage: 19.3 },
          },
        });
      }
      if (connectionId === "cx1") {
        return Response.json({
          quotas: {
            session: { used: 18, total: 100, resetAt: "2026-12-08T06:00:00.000Z" },
            weekly: { used: 44, total: 100, resetAt: "2026-12-14T00:00:00.000Z" },
            review_session: { used: 10, total: 100, resetAt: "2026-12-08T05:00:00.000Z" },
            review_weekly: { used: 30, total: 100, resetAt: null },
            spark_session: { used: 22, total: 100, resetAt: "2026-12-08T07:00:00.000Z" },
            spark_weekly: { used: 65, total: 100, resetAt: "2026-12-15T00:00:00.000Z" },
          },
        });
      }
      return Response.json({ error: "not found" }, { status: 404 });
    });

    const res = await GET(...req("GET", "usage"));
    expect(res.status).toBe(200);
    const text = await res.text();
    expect(text).not.toContain("secret-");
    expect(JSON.parse(text)).toEqual({
      version: 1,
      accounts: [
        {
          id: "k1",
          label: "Kiro · a@b.c (google)",
          windows: [
            {
              id: "monthly",
              kind: "monthly",
              label: "Monthly",
              usedPercent: 42,
              resetsAt: "2026-12-01T00:00:00.000Z",
            },
          ],
        },
        {
          id: "c1",
          label: "Claude · max@example.com",
          windows: [
            {
              id: "session",
              kind: "session",
              label: "Session (5h)",
              usedPercent: 12,
              resetsAt: "2026-11-20T08:00:00.000Z",
            },
            {
              id: "weekly",
              kind: "weekly",
              label: "Weekly (7d)",
              usedPercent: 40,
              resetsAt: "2026-11-25T00:00:00.000Z",
            },
            {
              id: "weekly-sonnet",
              kind: "weekly",
              label: "Sonnet (Weekly)",
              usedPercent: 55,
            },
          ],
        },
        {
          id: "ag1",
          label: "Antigravity · dev@gmail.com",
          windows: [
            {
              id: "gemini-session",
              kind: "session",
              label: "Gemini (5h)",
              usedPercent: 10,
              resetsAt: "2026-12-03T18:00:00.000Z",
            },
            {
              id: "gemini-weekly",
              kind: "weekly",
              label: "Gemini (Weekly)",
              usedPercent: 25,
              resetsAt: "2026-12-10T00:00:00.000Z",
            },
            {
              id: "claude-gpt-weekly",
              kind: "weekly",
              label: "Claude & GPT (Weekly)",
              usedPercent: 80.7,
              resetsAt: "2026-12-08T12:00:00.000Z",
            },
          ],
        },
        {
          id: "cx1",
          label: "Codex · plus",
          windows: [
            {
              id: "session",
              kind: "session",
              label: "Session (5h)",
              usedPercent: 18,
              resetsAt: "2026-12-08T06:00:00.000Z",
            },
            {
              id: "weekly",
              kind: "weekly",
              label: "Weekly (7d)",
              usedPercent: 44,
              resetsAt: "2026-12-14T00:00:00.000Z",
            },
            {
              id: "review-session",
              kind: "session",
              label: "Review (5h)",
              usedPercent: 10,
              resetsAt: "2026-12-08T05:00:00.000Z",
            },
            {
              id: "review-weekly",
              kind: "weekly",
              label: "Review (Weekly)",
              usedPercent: 30,
            },
            {
              id: "spark-session",
              kind: "session",
              label: "Spark (5h)",
              usedPercent: 22,
              resetsAt: "2026-12-08T07:00:00.000Z",
            },
            {
              id: "spark-weekly",
              kind: "weekly",
              label: "Spark (Weekly)",
              usedPercent: 65,
              resetsAt: "2026-12-15T00:00:00.000Z",
            },
          ],
        },
      ],
    });
  });

  it("reports failing accounts, turned off or not, with empty windows without breaking healthy ones", async () => {
    mockConnections({
      kiro: [
        { id: "k-off-fail", email: "off@example.com", isActive: false },
        { id: "k-fail", email: "err@example.com", isActive: true },
      ],
      claude: [{ id: "c-throw", email: "boom@example.com", isActive: true }],
      antigravity: [{ id: "ag-ok", email: "ok@gmail.com", isActive: true }],
      codex: [
        { id: "cx-off-throw", email: "off@openai.com", isActive: false },
        { id: "cx-fail", email: "err@openai.com", isActive: true },
      ],
    });

    usageGET.mockImplementation(async (_req, { params }) => {
      const { connectionId } = await params;
      if (connectionId === "k-fail" || connectionId === "k-off-fail") {
        return Response.json(
          { error: "Upstream token Bearer secret-xyz rejected" },
          { status: 502 },
        );
      }
      if (connectionId === "c-throw" || connectionId === "cx-off-throw") {
        throw new Error("socket hang up secret-abc");
      }
      if (connectionId === "ag-ok") {
        return Response.json({
          quotas: {
            gemini_weekly: { used: 1200, total: 1000, resetAt: "not-a-date" },
          },
        });
      }
      if (connectionId === "cx-fail") {
        return Response.json(
          { error: "Codex token Bearer secret-cx rejected" },
          { status: 502 },
        );
      }
      throw new Error(`unexpected usage call for ${connectionId}`);
    });

    const res = await GET(...req("GET", "usage"));
    expect(res.status).toBe(200);
    const text = await res.text();
    expect(text).not.toContain("secret-");
    expect(JSON.parse(text)).toEqual({
      version: 1,
      accounts: [
        { id: "k-off-fail", label: "Kiro · off@example.com", windows: [] },
        { id: "k-fail", label: "Kiro · err@example.com", windows: [] },
        { id: "c-throw", label: "Claude · boom@example.com", windows: [] },
        {
          id: "ag-ok",
          label: "Antigravity · ok@gmail.com",
          windows: [
            {
              id: "gemini-weekly",
              kind: "weekly",
              label: "Gemini (Weekly)",
              usedPercent: 100,
            },
          ],
        },
        { id: "cx-off-throw", label: "Codex · off@openai.com", windows: [] },
        { id: "cx-fail", label: "Codex · err@openai.com", windows: [] },
      ],
    });
    expect(usageGET).toHaveBeenCalledTimes(6);
  });

  it("times out a hanging account read well under T3's 10s deadline without breaking healthy accounts", async () => {
    vi.useFakeTimers();
    try {
      mockConnections({
        kiro: [
          { id: "k-hang", email: "slow@example.com", isActive: true },
          { id: "k-off-hang", email: "off@example.com", isActive: false },
        ],
        claude: [{ id: "c-fast", email: "fast@example.com", isActive: true }],
      });

      usageGET.mockImplementation(async (_req, { params }) => {
        const { connectionId } = await params;
        if (connectionId !== "c-fast") {
          return new Promise(() => {});
        }
        return Response.json({
          quotas: {
            "session (5h)": { used: 25, total: 100, resetAt: "2026-12-04T06:00:00.000Z" },
          },
        });
      });

      let settled = false;
      const pending = GET(...req("GET", "usage")).then((res) => {
        settled = true;
        return res;
      });

      await vi.advanceTimersByTimeAsync(8000);
      expect(settled).toBe(true);

      const res = await pending;
      expect(res.status).toBe(200);
      expect(await res.json()).toEqual({
        version: 1,
        accounts: [
          { id: "k-hang", label: "Kiro · slow@example.com", windows: [] },
          { id: "k-off-hang", label: "Kiro · off@example.com", windows: [] },
          {
            id: "c-fast",
            label: "Claude · fast@example.com",
            windows: [
              {
                id: "session",
                kind: "session",
                label: "Session (5h)",
                usedPercent: 25,
                resetsAt: "2026-12-04T06:00:00.000Z",
              },
            ],
          },
        ],
      });
    } finally {
      vi.useRealTimers();
    }
  });

});

describe("hubQuotas", () => {
  it("shapes Claude usage into Anthropic windows and scoped limits", () => {
    const out = buildHubUsageBody("claude", {
      plan: "Claude Code",
      extraUsage: { is_enabled: false },
      quotas: {
        "session (5h)": { used: 12, total: 100, resetAt: "2026-11-20T08:00:00.000Z" },
        "weekly (7d)": { used: 40, total: 100, resetAt: "2026-11-25T00:00:00.000Z" },
        "weekly fable (7d)": { used: 55, total: 100, resetAt: "2026-11-25T00:00:00.000Z" },
      },
    });
    expect(out).toEqual({
      five_hour: { utilization: 12, resets_at: "2026-11-20T08:00:00.000Z" },
      seven_day: { utilization: 40, resets_at: "2026-11-25T00:00:00.000Z" },
      extra_usage: { is_enabled: false },
      limits: [
        {
          kind: "weekly_scoped",
          percent: 55,
          resets_at: "2026-11-25T00:00:00.000Z",
          scope: { model: { display_name: "Fable" } },
        },
      ],
    });
  });

  it("has no usage body when no quota has a usable window", () => {
    expect(buildHubUsageBody("kiro", { quotas: { credit: { used: 0, total: 0 } } })).toBeNull();
  });

  it("shapes paid Antigravity summary buckets into five_hour, seven_day, and weekly_scoped limits", () => {
    const paid = buildHubUsageBody("antigravity", {
      plan: "Google AI Pro",
      quotas: {
        gemini_session: { used: 100, total: 1000, resetAt: "2026-12-03T18:00:00.000Z", remainingPercentage: 90 },
        gemini_weekly: { used: 250, total: 1000, resetAt: "2026-12-10T00:00:00.000Z", remainingPercentage: 75 },
        gemini_argon_weekly: { used: 570, total: 1000, resetAt: "2026-12-09T08:00:00.000Z", remainingPercentage: 43 },
        claude_gpt_session: { used: 400, total: 1000, resetAt: "2026-12-03T17:00:00.000Z", remainingPercentage: 60 },
        claude_gpt_weekly: { used: 807, total: 1000, resetAt: "2026-12-08T12:00:00.000Z", remainingPercentage: 19.3 },
      },
    });
    expect(paid).toEqual({
      five_hour: { utilization: 40, resets_at: "2026-12-03T17:00:00.000Z" },
      seven_day: { utilization: 80.7, resets_at: "2026-12-08T12:00:00.000Z" },
      limits: [
        { kind: "weekly_scoped", percent: 10, resets_at: "2026-12-03T18:00:00.000Z", scope: { model: { display_name: "Gemini (5h)" } } },
        { kind: "weekly_scoped", percent: 25, resets_at: "2026-12-10T00:00:00.000Z", scope: { model: { display_name: "Gemini (Weekly)" } } },
        { kind: "weekly_scoped", percent: 57, resets_at: "2026-12-09T08:00:00.000Z", scope: { model: { display_name: "Gemini 4 Argon (Weekly)" } } },
        { kind: "weekly_scoped", percent: 40, resets_at: "2026-12-03T17:00:00.000Z", scope: { model: { display_name: "Claude & GPT (5h)" } } },
        { kind: "weekly_scoped", percent: 80.7, resets_at: "2026-12-08T12:00:00.000Z", scope: { model: { display_name: "Claude & GPT (Weekly)" } } },
      ],
    });
  });

  it("shapes free-tier Antigravity weekly buckets with null five_hour", () => {
    const free = buildHubUsageBody("antigravity", {
      plan: "Starter",
      quotas: {
        gemini_weekly: { used: 0, total: 1000, resetAt: "2026-12-10T00:00:00.000Z", remainingPercentage: 100 },
        claude_gpt_weekly: { used: 1000, total: 1000, resetAt: "2026-12-08T12:00:00.000Z", remainingPercentage: 0 },
      },
    });
    expect(free).toEqual({
      five_hour: null,
      seven_day: { utilization: 100, resets_at: "2026-12-08T12:00:00.000Z" },
      limits: [
        { kind: "weekly_scoped", percent: 0, resets_at: "2026-12-10T00:00:00.000Z", scope: { model: { display_name: "Gemini (Weekly)" } } },
        { kind: "weekly_scoped", percent: 100, resets_at: "2026-12-08T12:00:00.000Z", scope: { model: { display_name: "Claude & GPT (Weekly)" } } },
      ],
    });
  });

  it("falls back to per-model Antigravity quotas when summary buckets are absent", () => {
    const perModel = buildHubUsageBody("antigravity", {
      plan: "Pro",
      quotas: {
        "gemini-3.8-flash-high": { used: 150, total: 1000, resetAt: "2026-12-03T19:00:00.000Z", remainingPercentage: 85 },
        "gemini-4-argon-high": { used: 570, total: 1000, resetAt: "2026-12-03T20:00:00.000Z", remainingPercentage: 43 },
        "claude-sonnet-4-6": { used: 290, total: 1000, resetAt: "2026-12-03T18:00:00.000Z", remainingPercentage: 71 },
      },
    });
    expect(perModel).toEqual({
      five_hour: { utilization: 57, resets_at: "2026-12-03T20:00:00.000Z" },
      seven_day: null,
      limits: [
        { kind: "weekly_scoped", percent: 15, resets_at: "2026-12-03T19:00:00.000Z", scope: { model: { display_name: "Gemini (5h)" } } },
        { kind: "weekly_scoped", percent: 57, resets_at: "2026-12-03T20:00:00.000Z", scope: { model: { display_name: "Gemini 4 Argon (5h)" } } },
        { kind: "weekly_scoped", percent: 29, resets_at: "2026-12-03T18:00:00.000Z", scope: { model: { display_name: "Claude & GPT (5h)" } } },
      ],
    });
  });

  it("does not duplicate an exhausted Antigravity weekly limit as a 5h session bucket", () => {
    const deduped = buildHubUsageBody("antigravity", {
      quotas: {
        "gemini-3.8-flash-high": { used: 1000, total: 1000, resetAt: "2026-12-10T06:00:00.000Z", remainingPercentage: 0 },
        gemini_weekly: { used: 1000, total: 1000, resetAt: "2026-12-10T06:00:00.000Z", remainingPercentage: 0 },
      },
    });
    expect(deduped).toEqual({
      five_hour: null,
      seven_day: { utilization: 100, resets_at: "2026-12-10T06:00:00.000Z" },
      limits: [
        { kind: "weekly_scoped", percent: 100, resets_at: "2026-12-10T06:00:00.000Z", scope: { model: { display_name: "Gemini (Weekly)" } } },
      ],
    });
  });

  it("shapes Codex 5h, weekly, review, and spark limits", () => {
    const full = buildHubUsageBody("codex", {
      plan: "pro",
      quotas: {
        session: { used: 18, total: 100, remaining: 82, resetAt: "2026-12-08T06:00:00.000Z" },
        weekly: { used: 44, total: 100, remaining: 56, resetAt: "2026-12-14T00:00:00.000Z" },
        review_session: { used: 10, total: 100, remaining: 90, resetAt: "2026-12-08T05:00:00.000Z" },
        review_weekly: { used: 30, total: 100, remaining: 70, resetAt: "2026-12-14T00:00:00.000Z" },
        spark_session: { used: 22, total: 100, remaining: 78, resetAt: "2026-12-08T07:00:00.000Z" },
        spark_weekly: { used: 65, total: 100, remaining: 35, resetAt: "2026-12-15T00:00:00.000Z" },
      },
    });
    expect(full).toEqual({
      five_hour: { utilization: 18, resets_at: "2026-12-08T06:00:00.000Z" },
      seven_day: { utilization: 44, resets_at: "2026-12-14T00:00:00.000Z" },
      limits: [
        { kind: "weekly_scoped", percent: 10, resets_at: "2026-12-08T05:00:00.000Z", scope: { model: { display_name: "Review (5h)" } } },
        { kind: "weekly_scoped", percent: 30, resets_at: "2026-12-14T00:00:00.000Z", scope: { model: { display_name: "Review (Weekly)" } } },
        { kind: "weekly_scoped", percent: 22, resets_at: "2026-12-08T07:00:00.000Z", scope: { model: { display_name: "Spark (5h)" } } },
        { kind: "weekly_scoped", percent: 65, resets_at: "2026-12-15T00:00:00.000Z", scope: { model: { display_name: "Spark (Weekly)" } } },
      ],
    });
  });

  it("omits limits for Codex when only main windows exist", () => {
    const mainOnly = buildHubUsageBody("codex", {
      plan: "plus",
      quotas: {
        weekly: { used: 72, total: 100, remaining: 28, resetAt: "2026-12-14T00:00:00.000Z" },
      },
    });
    expect(mainOnly).toEqual({
      five_hour: null,
      seven_day: { utilization: 72, resets_at: "2026-12-14T00:00:00.000Z" },
    });
  });

  it("keeps Claude scoped window ids unique when names differ only in punctuation or case", () => {
    const windows = buildHttpQuotaWindows("claude", {
      quotas: {
        "weekly claude-4 (7d)": { used: 10, total: 100, resetAt: null },
        "weekly claude.4 (7d)": { used: 20, total: 100, resetAt: null },
        "weekly Claude-4 (7d)": { used: 30, total: 100, resetAt: null },
      },
    });
    expect(new Set(windows.map((w) => w.id)).size).toBe(3);
  });

  it("rounds Kiro utilization consistently across http windows and hub body", () => {
    const kiroUsage = { quotas: { credit: { used: 1, total: 3, resetAt: "2026-12-01T00:00:00.000Z" } } };
    expect(buildHttpQuotaWindows("kiro", kiroUsage)[0].usedPercent).toBe(33.3);
    expect(buildHubUsageBody("kiro", kiroUsage).seven_day.utilization).toBe(33.3);
  });

  it("clamps out-of-range quota values and skips NaN windows", () => {
    const clampUsage = {
      quotas: {
        "session (5h)": { used: 140, total: 100, resetAt: "2026-12-04T06:00:00.000Z" },
        "weekly (7d)": { used: Number.NaN, total: 100, resetAt: null },
        "weekly sonnet (7d)": { used: -5, total: 100, resetAt: null },
      },
    };
    expect(buildHttpQuotaWindows("claude", clampUsage)).toEqual([
      { id: "session", kind: "session", label: "Session (5h)", usedPercent: 100, resetsAt: "2026-12-04T06:00:00.000Z" },
      { id: "weekly-sonnet", kind: "weekly", label: "Sonnet (Weekly)", usedPercent: 0 },
    ]);
    expect(buildHubUsageBody("claude", clampUsage)).toEqual({
      five_hour: { utilization: 100, resets_at: "2026-12-04T06:00:00.000Z" },
      seven_day: null,
      extra_usage: null,
      limits: [
        { kind: "weekly_scoped", percent: 0, resets_at: null, scope: { model: { display_name: "Sonnet" } } },
      ],
    });
  });
});
