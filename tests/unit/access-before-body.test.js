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
const LIMIT = 1024 * 1024;
const LAST_CHUNK = Buffer.from("0\r\n\r\n");

let database;
let server;
let apiKey;
let served;
let holdAnswers;

beforeAll(async () => {
  database = await openIsolatedDb("regent-access-before-body-");
  apiKey = (await database.db.createApiKey("acme", "machine-fixture")).key;
  const { installRefusalBeforeBody } = await import("@/lib/auth/refusalBeforeBody.js");
  installRefusalBeforeBody();

  require("../../custom-server.js");
  server = http.createServer((req, res) => {
    const request = { headers: req.headers, url: req.url, body: buffer(req) };
    served.push(request);
    Promise.all([request.body, holdAnswers?.promise]).then(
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
  holdAnswers = undefined;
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

function chunk(piece) {
  return Buffer.concat([
    Buffer.from(`${piece.length.toString(16)}\r\n`),
    piece,
    Buffer.from("\r\n"),
  ]);
}

function startOfStatedBody(headers, path) {
  return [
    requestHead({ ...headers, "Content-Length": HALF_GIGABYTE }, path),
    Buffer.alloc(64 * 1024),
  ];
}

function startOfChunkedBody(headers, path) {
  return [
    requestHead({ ...headers, "Transfer-Encoding": "chunked" }, path),
    chunk(Buffer.alloc(LIMIT)),
    chunk(Buffer.alloc(1)),
  ];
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

describe.each([
  ["an h2c", UPGRADE],
  ["an ordinary", {}],
])("%s request whose sender may not come in", (_transport, transport) => {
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
      const sender = { ...transport, ...REMOTE, ...headers };

      const replies = [
        await sendInPieces(startOfStatedBody(sender, path)),
        await sendInPieces(startOfChunkedBody(sender, path)),
      ];

      for (const reply of replies) {
        expect(reply).toMatch(new RegExp(`^HTTP/1\\.1 ${status} `));
        expect(reply).toMatch(/\r\nconnection: close\r\n/i);
        expect(reply).toContain(answer);
      }
      expect(served).toEqual([]);
    },
  );

  it("gets the status and headers of the refusal for a HEAD request", async () => {
    const reply = await sendInPieces([
      requestHead(
        { ...transport, ...REMOTE, "Content-Length": HALF_GIGABYTE },
        "/v1/models",
        "HEAD",
      ),
    ]);

    expect(reply).toMatch(/^HTTP\/1\.1 401 /);
    expect(reply).toMatch(/\r\n\r\n$/);
    expect(served).toEqual([]);
  });

  it("is refused a change in demo mode while most of its body is unsent", async () => {
    vi.stubEnv("REGENT_DEMO", "1");

    const reply = await sendInPieces(
      startOfStatedBody({ ...transport, ...REMOTE }, "/api/providers"),
    );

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
      sender.write(requestHead({ ...transport, ...REMOTE, "Content-Length": HALF_GIGABYTE }));
      await refused;
      sender.write(Buffer.alloc(64 * 1024));
      expect(serverSocket.destroyed).toBe(false);

      vi.runAllTimers();

      expect(serverSocket.destroyed).toBe(true);
    } finally {
      sender.destroy();
    }
  });

  it.each(["//", "http://["])(
    "is answered 400 without a logged error for the path %s",
    async (path) => {
      const logged = vi.spyOn(console, "error").mockImplementation(() => {});

      const reply = await sendInPieces([
        requestHead({ ...transport, ...REMOTE, "Content-Length": HALF_GIGABYTE }, path),
      ]);

      expect(reply).toMatch(/^HTTP\/1\.1 400 /);
      expect(logged).not.toHaveBeenCalled();
      expect(served).toEqual([]);
    },
  );
});

describe.each([
  ["an h2c", UPGRADE],
  ["an ordinary", { Connection: "close" }],
])("%s request to a path open to everyone", (_transport, transport) => {
  const remote = { ...transport, ...REMOTE };

  it.each([
    ["the login", "/api/auth/login"],
    ["the SAML sign-in", "/api/auth/saml/acs"],
    ["the customer view", "/api/customer/usage"],
    ["a page", "/login"],
    ["an unknown path", "/nothing-here"],
    ["the unguarded model endpoint", "/systemone"],
  ])("is cut off above the limit on %s", async (_, path) => {
    const replies = [
      await sendInPieces([requestHead({ ...remote, "Content-Length": LIMIT + 1 }, path)]),
      await sendInPieces(startOfChunkedBody(remote, path)),
    ];

    for (const reply of replies) {
      expect(reply).toMatch(/^HTTP\/1\.1 413 /);
      expect(reply).toContain("Request body too large without an API key or sign-in");
    }
    expect(served).toEqual([]);
  });

  it("has a body of exactly the limit handed on unchanged", async () => {
    const body = randomBytes(LIMIT);

    await sendInPieces([
      requestHead({ ...remote, "Content-Length": LIMIT }, "/api/auth/saml/acs"),
      body,
    ]);
    await sendInPieces([
      requestHead({ ...remote, "Transfer-Encoding": "chunked" }, "/api/auth/saml/acs"),
      chunk(body.subarray(0, 70_001)),
      chunk(body.subarray(70_001)),
      LAST_CHUNK,
    ]);

    expect(served).toHaveLength(2);
    for (const request of served) expect(body.equals(await request.body)).toBe(true);
  });
});

describe("a caller on this machine without a key or sign-in", () => {
  const body = Buffer.alloc(LIMIT + 1);
  const send = (path) =>
    sendInPieces([requestHead({ Connection: "close", "Content-Length": body.length }, path), body]);

  it.each(["/v1/chat/completions", "/systemone", "/SystemOne"])(
    "can send a large body to the model path %s",
    async (path) => {
      expect(await send(path)).toMatch(/^HTTP\/1\.1 200 /);
    },
  );

  it("can't send one to the login", async () => {
    expect(await send("/api/auth/login")).toMatch(/^HTTP\/1\.1 413 /);
  });
});

it.each([
  ["a valid key", async () => ({ "x-api-key": apiKey }), "/systemone"],
  [
    "a sign-in",
    async () => {
      const { createDashboardAuthToken } = await import("@/lib/auth/dashboardSession.js");
      return { Cookie: `auth_token=${await createDashboardAuthToken()}` };
    },
    "/__mimo_login/mimo/upload",
  ],
])(
  "a remote caller with %s can send a large body to an open path",
  async (_, credentials, path) => {
    const headers = { Connection: "close", ...REMOTE, ...(await credentials()) };
    const body = Buffer.alloc(LIMIT + 1);

    const reply = await sendInPieces([
      requestHead({ ...headers, "Content-Length": body.length }, path),
      body,
    ]);

    expect(reply).toMatch(/^HTTP\/1\.1 200 /);
  },
);

describe("requests that share a connection", () => {
  it("are each answered when their bodies are small", async () => {
    const reply = await sendInPieces([
      requestHead(REMOTE),
      requestHead({ ...REMOTE, "Content-Length": 2 }),
      Buffer.from("{}"),
      requestHead({ ...REMOTE, "Transfer-Encoding": "chunked" }),
      chunk(Buffer.from("{}")),
      LAST_CHUNK,
      requestHead({ ...REMOTE, Connection: "close" }),
    ]);

    expect(reply.match(/HTTP\/1\.1 200 /g)).toHaveLength(4);
  });

  it("keep the earlier answer whole when a later one is refused", async () => {
    holdAnswers = Promise.withResolvers();
    const { socket, reply } = connect();
    socket.write(requestHead(REMOTE));
    socket.write(requestHead({ ...REMOTE, "Content-Length": HALF_GIGABYTE }));
    await expect.poll(() => served.length).toBe(1);
    await globalThis[Symbol.for("regent.refusalBeforeBody")]({
      method: "POST",
      url: "/v1/chat/completions",
      headers: {},
    });
    await new Promise((resolve) => setImmediate(resolve));

    holdAnswers.resolve();

    expect(await reply).toMatch(/^HTTP\/1\.1 200 [^]*served[^]*HTTP\/1\.1 401 /);
  });
});

describe.each([
  ["an h2c", UPGRADE],
  ["an ordinary", { Connection: "close" }],
])("%s request with a valid key", (_transport, transport) => {
  const body = randomBytes(3 * 1024 * 1024 + 17);
  const pieces = [];
  for (let i = 0; i < body.length; i += 50_021) pieces.push(body.subarray(i, i + 50_021));

  const head = (framing) =>
    requestHead({ ...transport, ...REMOTE, Authorization: `Bearer ${apiKey}`, ...framing });

  it.each([
    ["in many pieces", () => [head({ "Content-Length": body.length }), ...pieces]],
    [
      "together with the headers",
      () => [Buffer.concat([head({ "Content-Length": body.length }), body])],
    ],
    [
      "without a stated length",
      () => [head({ "Transfer-Encoding": "chunked" }), ...pieces.map(chunk), LAST_CHUNK],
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
});

it("large requests are served with one warning in all while the access check is not installed", async () => {
  const check = Symbol.for("regent.refusalBeforeBody");
  const realCheck = globalThis[check];
  const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  const body = Buffer.alloc(LIMIT + 1);
  const large = [requestHead({ Connection: "close", "Content-Length": body.length }), body];
  delete globalThis[check];
  try {
    await sendInPieces(large);
    await sendInPieces(large);
  } finally {
    globalThis[check] = realCheck;
  }

  expect(served).toHaveLength(2);
  expect(warn).toHaveBeenCalledExactlyOnceWith(expect.stringContaining("large request"));
});

describe.each([
  ["an h2c", UPGRADE],
  ["an ordinary", { Connection: "close" }],
])("%s request with a small body", (_transport, transport) => {
  const body = Buffer.from('{"model":"test"}');
  const stated = requestHead({ ...transport, ...REMOTE, "Content-Length": body.length });
  const chunked = requestHead({ ...transport, ...REMOTE, "Transfer-Encoding": "chunked" });

  it.each([
    ["after the headers", [stated, body]],
    ["together with the headers", [Buffer.concat([stated, body])]],
    ["without a stated length", [chunked, chunk(body), LAST_CHUNK]],
  ])("is answered and closed when the body comes %s", async (_, wire) => {
    const reply = await sendInPieces(wire);

    expect(reply).toMatch(/^HTTP\/1\.1 200 /);
    expect(reply).toMatch(/\r\nconnection: close\r\n/i);
    expect(served).toHaveLength(1);
    expect(body.equals(await served[0].body)).toBe(true);
  });
});

it("a WebSocket upgrade still goes to the upgrade listener", async () => {
  const upgraded = once(server, "upgrade");

  const reply = await sendInPieces([
    requestHead({ Connection: "Upgrade", Upgrade: "websocket" }, "/", "GET"),
  ]);

  const [request] = await upgraded;
  expect(request.headers.upgrade).toBe("websocket");
  expect(reply).toBe("");
  expect(served).toEqual([]);
});

describe("an h2c request", () => {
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
