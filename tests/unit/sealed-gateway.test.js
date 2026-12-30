import { once } from "node:events";
import { mkdtemp, readFile, rm, stat } from "node:fs/promises";
import { createServer, request } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { json } from "node:stream/consumers";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import { createGateway } from "../../sealed-server/gateway.js";
import { generateKeyPair, sealRequest } from "../../sealed-server/protocol.js";
import { createPrivateKeyFile, readSettings } from "../../sealed-server/settings.js";

const PROMPT = JSON.stringify({ messages: [{ role: "user", content: "Où est la clé ? 🔑" }] });

let keys;
let received;
let answerLocally;
let local;
let gateway;
let gatewayUrl;

async function listen(server) {
  await once(server.listen(0, "127.0.0.1"), "listening");
  return new URL(`http://127.0.0.1:${server.address().port}`);
}

function stop(server) {
  server.close();
  server.closeAllConnections();
}

beforeAll(async () => {
  keys = await generateKeyPair();
});

beforeEach(async () => {
  received = [];
  answerLocally = (response) => response.end("{}");
  local = createServer((incoming, response) => {
    const chunks = [];
    incoming.on("data", (chunk) => chunks.push(chunk));
    incoming.on("end", () => {
      const { method, url, headers } = incoming;
      received.push({ method, url, headers, body: Buffer.concat(chunks).toString() });
      answerLocally(response);
    });
  });
  gateway = createGateway({ privateKey: keys.privateKey, localServer: await listen(local) });
  gatewayUrl = await listen(gateway);
});

afterEach(() => {
  vi.restoreAllMocks();
  stop(gateway);
  stop(local);
});

async function sendSealed(path, { headers, signal, publicKey = keys.publicKey } = {}) {
  const sealed = await sealRequest(publicKey, new TextEncoder().encode(PROMPT));
  const wire = await fetch(new URL(path, gatewayUrl), {
    method: "POST",
    headers: { ...headers, ...sealed.headers },
    body: sealed.body,
    signal,
  });
  return { wire, open: () => sealed.openResponse(wire) };
}

async function get(path) {
  const { hostname, port } = gatewayUrl;
  const [response] = await once(request({ hostname, port, path }).end(), "response");
  return response;
}

async function statusOfGet(path) {
  const response = await get(path);
  response.resume();
  return response.statusCode;
}

describe("the sealed gateway", () => {
  it("forwards a decrypted request with its path and sign-in, and encrypts a rejection", async () => {
    answerLocally = (response) => {
      response.writeHead(422, { "content-type": "application/problem+json" });
      response.end('{"error":"unknown model"}');
    };
    const { wire, open } = await sendSealed("/v1/chat/completions?beta=true", {
      headers: { authorization: "Bearer demo", "x-api-key": "demo", "x-host-trace": "1" },
    });
    expect(wire.status).toBe(200);
    const reply = await open();

    expect(reply.status).toBe(422);
    expect(reply.headers.get("content-type")).toBe("application/problem+json");
    expect(await reply.text()).toBe('{"error":"unknown model"}');
    expect(received).toHaveLength(1);
    expect(received[0]).toMatchObject({
      method: "POST",
      url: "/v1/chat/completions?beta=true",
      body: PROMPT,
      headers: {
        authorization: "Bearer demo",
        "x-api-key": "demo",
        "content-type": "application/json",
      },
    });
    expect(received[0].headers).not.toHaveProperty("x-host-trace");
  });

  it("hands on each streamed chunk before the next one exists", async () => {
    let stream;
    answerLocally = (response) => {
      stream = response;
      response.writeHead(200, { "content-type": "text/event-stream" });
      response.write("data: 1\n\n");
    };
    const reply = await (await sendSealed("/v1/chat/completions")).open();
    const reader = reply.body.pipeThrough(new TextDecoderStream()).getReader();

    expect((await reader.read()).value).toBe("data: 1\n\n");
    stream.write("data: 2\n\n");
    expect((await reader.read()).value).toBe("data: 2\n\n");
    stream.end();
    expect((await reader.read()).done).toBe(true);
  });

  it("gives an error and logs it without content when the local server breaks off", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    answerLocally = (response) => {
      response.writeHead(200, { "content-type": "text/event-stream" });
      response.write("data: 1\n\n", () => response.destroy());
    };
    const { open } = await sendSealed("/v1/chat/completions");
    const text = open().then((reply) => reply.text());
    await expect(text).rejects.toThrow("changed or cut short");
    expect(log.mock.calls).toEqual([["A reply broke off before its end."]]);
  });

  it("refuses an unencrypted request and says so", async () => {
    const response = await fetch(new URL("/v1/chat/completions", gatewayUrl), {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: PROMPT,
    });
    const text = await response.text();
    expect(response.status).toBe(400);
    expect(JSON.parse(text).error).toMatchObject({
      type: "invalid_request_error",
      code: "request_not_encrypted",
      message: expect.stringContaining("wasn't encrypted"),
    });
    expect(text).not.toContain("clé");
    expect(received).toEqual([]);
  });

  it("refuses a request made with another server's key and says so", async () => {
    const { publicKey } = await generateKeyPair();
    const { wire } = await sendSealed("/v1/chat/completions", { publicKey });
    const text = await wire.text();
    expect(wire.status).toBe(400);
    expect(JSON.parse(text).error).toMatchObject({
      type: "invalid_request_error",
      code: "request_not_decryptable",
      message: expect.stringContaining("couldn't be decrypted with this server's key"),
    });
    expect(text).not.toContain(keys.privateKey);
    expect(received).toEqual([]);
  });

  it("passes the model list and the health check through unencrypted", async () => {
    answerLocally = (response) => response.end('{"data":[]}');
    const response = await fetch(new URL("/v1/models?limit=5", gatewayUrl), {
      headers: { authorization: "Bearer demo" },
    });
    expect(await response.json()).toEqual({ data: [] });
    expect(await statusOfGet("/health")).toBe(200);
    expect(received.map(({ url }) => url)).toEqual(["/v1/models?limit=5", "/health"]);
    expect(received[0].headers.authorization).toBe("Bearer demo");
  });

  it.each([
    "/slots",
    "/slots?x=/models",
    "/models/../slots",
    "/health?include_slots",
    "/v1/responses/1",
  ])("refuses an unencrypted GET of %s, since the reply can hold prompts", async (path) => {
    expect(await statusOfGet(path)).toBe(400);
    expect(received).toEqual([]);
  });

  it("reaches only the local server, whatever address the request names", async () => {
    expect(await statusOfGet("http://other.invalid/v1/models")).toBe(200);
    expect(await statusOfGet("//other.invalid/v1/models")).toBe(200);
    expect(received.map(({ url }) => url)).toEqual(["/v1/models", "//other.invalid/v1/models"]);
  });

  it("refuses an address it can't read", async () => {
    const response = await get("http://:80/v1/models");
    expect(response.statusCode).toBe(400);
    expect((await json(response)).error).toMatchObject({
      type: "invalid_request_error",
      code: "invalid_request_address",
    });
    expect(received).toEqual([]);
  });

  it("doesn't follow the local server's redirect", async () => {
    answerLocally = (response) => {
      response.writeHead(307, { location: "http://other.invalid/" }).end();
    };
    const reply = await (await sendSealed("/v1/chat/completions")).open();
    expect(reply.status).toBe(307);
  });

  it.each([
    ["before the reply starts", () => {}],
    ["in the middle of a stream", (response) => response.write("data: 1\n\n")],
  ])("cancels the local request when the caller cancels %s", async (_name, begin) => {
    const started = Promise.withResolvers();
    const stopped = Promise.withResolvers();
    answerLocally = (response) => {
      response.on("close", stopped.resolve);
      begin(response);
      started.resolve();
    };
    const caller = new AbortController();
    const call = sendSealed("/v1/chat/completions", { signal: caller.signal })
      .then(({ open }) => open())
      .then((reply) => reply.text());
    const outcome = expect(call).rejects.toMatchObject({ name: "AbortError" });
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    await started.promise;
    caller.abort();
    await stopped.promise;
    await outcome;
    expect(log).not.toHaveBeenCalled();
  });

  it("answers 503 while the local server isn't running", async () => {
    stop(local);
    const reply = await (await sendSealed("/v1/chat/completions")).open();
    expect(reply.status).toBe(503);
    expect((await reply.json()).error.code).toBe("local_server_unreachable");
  });
});

describe("the sealed server's settings", () => {
  let folder;
  beforeEach(async () => {
    folder = await mkdtemp(join(tmpdir(), "sealed-server-"));
  });
  afterEach(() => rm(folder, { recursive: true }));

  it("keep a new private key in a file only its owner can read, and never replace it", async () => {
    const env = { PRIVATE_KEY_FILE: join(folder, "private-key") };
    const { publicKey } = await createPrivateKeyFile(env);
    const saved = await readFile(env.PRIVATE_KEY_FILE, "utf8");

    expect((await stat(env.PRIVATE_KEY_FILE)).mode & 0o777).toBe(0o600);
    await expect(createPrivateKeyFile(env)).rejects.toThrow("EEXIST");
    expect(await readFile(env.PRIVATE_KEY_FILE, "utf8")).toBe(saved);
    expect(await readSettings(env)).toMatchObject({ publicKey, privateKey: saved.trim() });
  });

  it("take the private key from the environment", async () => {
    expect(await readSettings({ PRIVATE_KEY: keys.privateKey })).toMatchObject(keys);
  });

  it("reject a broken private key without printing it", async () => {
    const error = await readSettings({ PRIVATE_KEY: "broken-key" }).catch((e) => e);
    expect(error.message).toContain("private key isn't valid");
    expect(error.message).not.toContain("broken-key");
  });

  it.each(["https://127.0.0.1", "http://127.0.0.1:8080/v1", "http://user:pass@127.0.0.1"])(
    "reject %s as the local server",
    async (LOCAL_SERVER) => {
      const env = { PRIVATE_KEY: keys.privateKey, LOCAL_SERVER };
      await expect(readSettings(env)).rejects.toThrow("LOCAL_SERVER must look like");
    },
  );
});
