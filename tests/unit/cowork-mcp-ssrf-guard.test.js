/**
 * SSRF guard on POST /api/cli-tools/cowork-mcp-tools (#3782).
 *
 * Remote callers must not be able to force server-side fetches to
 * internal URLs; local-host use (self-hosted MCP servers) keeps working.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vite-plus/test";

const { lookup } = vi.hoisted(() => ({ lookup: vi.fn() }));
vi.mock("node:dns", () => ({ default: { promises: { lookup } }, promises: { lookup } }));

vi.mock("next/server", () => ({
  NextResponse: {
    json: (body, init) =>
      new Response(JSON.stringify(body), {
        status: init?.status ?? 200,
        headers: { "content-type": "application/json" },
      }),
  },
}));

const { POST } = await import(
  "../../src/app/api/cli-tools/cowork-mcp-tools/route.js"
);

function remoteRequest(url) {
  return new Request("http://gateway.example.com/api/cli-tools/cowork-mcp-tools", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ url }),
  });
}

describe("cowork-mcp-tools SSRF guard", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  it("rejects loopback URLs from remote callers without fetching", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch");
    const res = await POST(remoteRequest("http://127.0.0.1:18731/internal-admin"));
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: "URL not allowed" });
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("rejects private-network URLs from remote callers", async () => {
    for (const url of ["http://10.0.0.5/mcp", "http://192.168.1.1/mcp", "http://localhost:3000/mcp"]) {
      const res = await POST(remoteRequest(url));
      expect(res.status, `should reject ${url}`).toBe(400);
    }
  });

  it("still requires a url", async () => {
    const res = await POST(
      new Request("http://gateway.example.com/api/cli-tools/cowork-mcp-tools", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({}),
      })
    );
    expect(res.status).toBe(400);
  });
});

const PEER_TOKEN = "peer-token-fixture";
const ADDRESSES = {
  "mcp.example.test": "203.0.113.10",
  "moved.example.test": "203.0.113.11",
  "inside.example.test": "10.0.0.5",
};

function localRequest(url) {
  return new Request("http://localhost:20128/api/cli-tools/cowork-mcp-tools", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "x-9r-peer-token": PEER_TOKEN,
      "x-9r-real-ip": "127.0.0.1",
    },
    body: JSON.stringify({ url }),
  });
}

function mcpServer(url, { headers, body }) {
  const { method } = JSON.parse(body);
  const hasSession = new Headers(headers).get("mcp-session-id") === "session-1";
  if (method !== "initialize" && !hasSession) return new Response(null, { status: 400 });
  const result = method === "tools/list" ? { tools: [{ name: "search", description: "Finds" }] } : {};
  const response = Response.json(
    { jsonrpc: "2.0", id: 2, result },
    { headers: { "mcp-session-id": "session-1" } },
  );
  Object.defineProperty(response, "url", { value: url });
  return response;
}

const redirectTo = (location) => new Response(null, { status: 307, headers: { location } });

describe("cowork-mcp-tools names and redirects", () => {
  let network;
  let reached;

  beforeEach(() => {
    vi.stubEnv("NINEROUTER_PEER_TOKEN", PEER_TOKEN);
    lookup.mockImplementation(async (host) => [{ address: ADDRESSES[host], family: 4 }]);
    network = {
      "http://127.0.0.1:18731/mcp": mcpServer,
      "https://inside.example.test/mcp": mcpServer,
    };
    reached = [];
    vi.stubGlobal("fetch", async (url, init) => {
      reached.push(url);
      const response = network[url](url, init);
      const location = response.headers.get("location");
      return location && init.redirect !== "manual" ? fetch(location, init) : response;
    });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  });

  it("refuses a remote caller's name that resolves to a private address", async () => {
    const res = await POST(remoteRequest("https://inside.example.test/mcp"));
    expect(await res.json()).toEqual({ error: expect.stringMatching(/Blocked URL/), tools: [] });
    expect(reached).toEqual([]);
  });

  it.each(["http://127.0.0.1:18731/mcp", "https://inside.example.test/mcp"])(
    "refuses a remote caller's redirect to %s",
    async (target) => {
      network["https://mcp.example.test/mcp"] = () => redirectTo(target);
      const res = await POST(remoteRequest("https://mcp.example.test/mcp"));
      expect(await res.json()).toEqual({ error: expect.stringMatching(/Blocked URL/), tools: [] });
      expect(reached).toEqual(["https://mcp.example.test/mcp"]);
    },
  );

  it("refuses a redirect to a private address after the server has opened a session", async () => {
    network["https://mcp.example.test/mcp"] = (url, init) =>
      JSON.parse(init.body).method === "initialize"
        ? mcpServer(url, init)
        : redirectTo("http://127.0.0.1:18731/mcp");
    const res = await POST(remoteRequest("https://mcp.example.test/mcp"));
    expect(await res.json()).toEqual({ error: expect.stringMatching(/Blocked URL/), tools: [] });
    expect(new Set(reached)).toEqual(new Set(["https://mcp.example.test/mcp"]));
  });

  it("lists a public server's tools for a remote caller, also when it has moved to another host", async () => {
    network["https://mcp.example.test/mcp"] = () => redirectTo("https://moved.example.test/mcp");
    network["https://moved.example.test/mcp"] = mcpServer;
    for (const url of ["https://moved.example.test/mcp", "https://mcp.example.test/mcp"]) {
      const res = await POST(remoteRequest(url));
      expect(await res.json()).toEqual({ tools: [{ name: "search", description: "Finds" }] });
    }
  });

  it("lists a private server's tools for a caller on this machine", async () => {
    const res = await POST(localRequest("http://127.0.0.1:18731/mcp"));
    expect(await res.json()).toEqual({ tools: [{ name: "search", description: "Finds" }] });
  });
});
