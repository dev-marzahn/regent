import { randomBytes } from "node:crypto";
import { once } from "node:events";
import http from "node:http";
import { createRequire } from "node:module";
import net from "node:net";
import { buffer } from "node:stream/consumers";
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vite-plus/test";
import { openIsolatedDb } from "./helpers/libSharedDb.js";

const require = createRequire(import.meta.url);

const REMOTE = { "X-Forwarded-For": "203.0.113.9" };
const UPGRADE = {
  Connection: "Upgrade, HTTP2-Settings",
  Upgrade: "h2c",
  "HTTP2-Settings": "AAEAAEAAAAIAAAAA",
};
const HALF_GIGABYTE = 512 * 1024 * 1024;

let database;
let server;
let apiKey;
let served;

beforeAll(async () => {
  database = await openIsolatedDb("regent-h2c-");
  apiKey = (await database.db.createApiKey("acme", "machine-fixture")).key;
  const { installRefusalBeforeBody } = await import("@/lib/auth/refusalBeforeBody.js");
  installRefusalBeforeBody();

  require("../../custom-server.js");
  server = http.createServer((req, res) => {
    const request = { headers: req.headers, url: req.url, body: buffer(req) };
    served.push(request);
    request.body.then(
      () => res.end("served"),
      () => res.destroy(),
    );
  });
  server.on("upgrade", (_req, socket) => socket.destroy());
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
});

afterAll(async () => {
  await new Promise((resolve) => server.close(resolve));
  delete globalThis[Symbol.for("regent.refusalBeforeBody")];
  database.close();
});

beforeEach(() => {
  served = [];
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

function requestHead(headers, path = "/v1/chat/completions", method = "POST") {
  const lines = Object.entries({ Host: "127.0.0.1", ...headers }).map(([k, v]) => `${k}: ${v}`);
  return Buffer.from([`${method} ${path} HTTP/1.1`, ...lines, "", ""].join("\r\n"));
}

function connect() {
  const socket = net.connect(server.address().port, "127.0.0.1");
  const reply = buffer(socket).then((bytes) => bytes.toString("latin1"));
  return { socket, reply };
}

async function sendInPieces(pieces) {
  const { socket, reply } = connect();
  socket.setNoDelay(true);
  for (const piece of pieces) {
    socket.write(piece);
    await new Promise((resolve) => setImmediate(resolve));
  }
  return reply;
}

describe("an h2c request whose sender may not come in", () => {
  it.each([
    ["no key", {}, "/v1/chat/completions", "401", "API key required for remote API access"],
    [
      "an unknown key",
      { Authorization: "Bearer sk-unknown" },
      "/v1/chat/completions",
      "401",
      "API key required for remote API access",
    ],
    ["no sign-in", {}, "/api/providers", "401", "Unauthorized"],
    ["no sign-in to a page", {}, "/dashboard/usage", "307", "location: /login"],
    [
      "no sign-in to a page named by its full URL",
      {},
      "http://localhost:20127/dashboard",
      "307",
      "location: /login",
    ],
    [
      "forged peer headers",
      { "X-9r-Real-Ip": "127.0.0.1", "X-9r-Peer-Token": "forged" },
      "/v1/chat/completions",
      "401",
      "API key required for remote API access",
    ],
  ])(
    "is refused with %s while most of its body is unsent",
    async (_, headers, path, status, answer) => {
      const head = requestHead(
        { ...UPGRADE, ...REMOTE, ...headers, "Content-Length": HALF_GIGABYTE },
        path,
      );

      const reply = await sendInPieces([head, Buffer.alloc(64 * 1024)]);

      expect(reply).toMatch(new RegExp(`^HTTP/1\\.1 ${status} `));
      expect(reply).toContain(answer);
      expect(served).toEqual([]);
    },
  );

  it("gets the status and headers of the refusal for a HEAD request", async () => {
    const reply = await sendInPieces([
      requestHead({ ...UPGRADE, ...REMOTE }, "/v1/models", "HEAD"),
    ]);

    expect(reply).toMatch(/^HTTP\/1\.1 401 /);
    expect(reply).toMatch(/\r\n\r\n$/);
    expect(served).toEqual([]);
  });

  it("is refused a change in demo mode while most of its body is unsent", async () => {
    vi.stubEnv("REGENT_DEMO", "1");

    const reply = await sendInPieces([
      requestHead({ ...UPGRADE, ...REMOTE, "Content-Length": HALF_GIGABYTE }, "/api/providers"),
      Buffer.alloc(64 * 1024),
    ]);

    expect(reply).toMatch(/^HTTP\/1\.1 403 /);
    expect(reply).toContain("DEMO_READ_ONLY");
    expect(served).toEqual([]);
  });

  it("is cut off when it keeps its connection open after the refusal", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const accepted = once(server, "connection");
    const sender = net.connect({
      port: server.address().port,
      host: "127.0.0.1",
      allowHalfOpen: true,
    });
    sender.on("error", () => {});
    try {
      const [serverSocket] = await accepted;
      const refused = once(sender, "end");
      sender.resume();
      sender.write(requestHead({ ...UPGRADE, ...REMOTE, "Content-Length": HALF_GIGABYTE }));
      await refused;
      sender.write(Buffer.alloc(64 * 1024));
      expect(serverSocket.destroyed).toBe(false);

      vi.runAllTimers();

      expect(serverSocket.destroyed).toBe(true);
    } finally {
      sender.destroy();
    }
  });

  it("is refused without a crash when the path is not a valid URL", async () => {
    const reply = await sendInPieces([
      requestHead({ ...UPGRADE, ...REMOTE, "Content-Length": HALF_GIGABYTE }, "http://["),
    ]);

    expect(reply).toBe("");
    expect(served).toEqual([]);
  });
});

describe("an h2c request with a valid key", () => {
  const body = randomBytes(3 * 1024 * 1024 + 17);
  const pieces = [];
  for (let i = 0; i < body.length; i += 50_021) pieces.push(body.subarray(i, i + 50_021));

  const head = (framing) =>
    requestHead({ ...UPGRADE, ...REMOTE, Authorization: `Bearer ${apiKey}`, ...framing });
  const chunked = (piece) =>
    Buffer.concat([Buffer.from(`${piece.length.toString(16)}\r\n`), piece, Buffer.from("\r\n")]);

  it.each([
    ["in many pieces", () => [head({ "Content-Length": body.length }), ...pieces]],
    [
      "together with the headers",
      () => [Buffer.concat([head({ "Content-Length": body.length }), body])],
    ],
    [
      "without a stated length",
      () => [
        head({ "Transfer-Encoding": "chunked" }),
        ...pieces.map(chunked),
        Buffer.from("0\r\n\r\n"),
      ],
    ],
  ])("has its body handed on unchanged when it comes %s", async (_, wire) => {
    const reply = await sendInPieces(wire());

    expect(reply).toMatch(/^HTTP\/1\.1 200 /);
    expect(served).toHaveLength(1);
    expect(body.equals(await served[0].body)).toBe(true);
  });

  it("never has a partial body handled as a complete one", async () => {
    const { socket, reply } = connect();
    socket.write(head({ "Content-Length": body.length }));
    socket.write(pieces[0]);
    await expect.poll(() => served.length).toBe(1);

    socket.end();

    await expect(served[0].body).rejects.toThrow("aborted");
    expect(await reply).not.toContain("200 OK");
  });

  it("is not served when its sender leaves during the access check", async () => {
    const check = Symbol.for("regent.refusalBeforeBody");
    const realCheck = globalThis[check];
    const left = Promise.withResolvers();
    const checking = Promise.withResolvers();
    globalThis[check] = async (req) => {
      checking.resolve(req);
      await left.promise;
      return realCheck(req);
    };
    try {
      const socket = net.connect(server.address().port, "127.0.0.1");
      socket.write(head({ "Content-Length": body.length }));
      const request = await checking.promise;
      const closed = new Promise((resolve) => request.socket.once("close", resolve));
      socket.destroy();
      await closed;
      left.resolve();
      await realCheck(request);
      await new Promise((resolve) => setImmediate(resolve));
      expect(served).toEqual([]);
    } finally {
      globalThis[check] = realCheck;
    }
  });

  it("is served with one warning in all while the access check is not installed", async () => {
    const check = Symbol.for("regent.refusalBeforeBody");
    const realCheck = globalThis[check];
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    delete globalThis[check];
    try {
      await sendInPieces([head({ "Content-Length": 2 }), Buffer.from("{}")]);
      await sendInPieces([head({ "Content-Length": 2 }), Buffer.from("{}")]);
    } finally {
      globalThis[check] = realCheck;
    }

    expect(served).toHaveLength(2);
    expect(warn).toHaveBeenCalledExactlyOnceWith(expect.stringContaining("h2c"));
  });

  it("reaches the app with the same headers as a normal request", async () => {
    const forged = {
      Authorization: `Bearer ${apiKey}`,
      "X-Forwarded-For": "203.0.113.9, 10.0.0.1",
      "X-9r-Real-Ip": "127.0.0.1",
      "X-9r-Peer-Token": "forged",
      "Content-Length": 2,
    };

    await sendInPieces([requestHead({ ...UPGRADE, ...forged }), Buffer.from("{}")]);
    await sendInPieces([requestHead({ Connection: "close", ...forged }), Buffer.from("{}")]);

    const [upgraded, normal] = served;
    expect(upgraded.headers).toEqual(normal.headers);
    expect(upgraded.headers).toMatchObject({
      "x-9r-real-ip": "203.0.113.9",
      "x-9r-via-proxy": "1",
      "x-9r-peer-token": process.env.NINEROUTER_PEER_TOKEN,
    });
  });
});
