import http from "node:http";
import { createRequire } from "node:module";
import net from "node:net";
import { buffer, text } from "node:stream/consumers";
import { afterAll, beforeAll, describe, expect, it } from "vite-plus/test";

const require = createRequire(import.meta.url);

const nodeMajor = Number(process.versions.node.split(".")[0]);
const createServer = http.createServer;

describe.skipIf(nodeMajor >= 26)("a Node that hands every upgrade to the listener", () => {
  let server;

  beforeAll(async () => {
    http.createServer = (_options, handler) => createServer(handler);
    require("../../custom-server.js");
    server = http.createServer(async (req, res) => {
      const { connection, upgrade, "http2-settings": settings } = req.headers;
      const body = await text(req);
      res.end(JSON.stringify({ connection, upgrade, settings, body }));
    });
    server.on("upgrade", (_req, socket) => socket.destroy());
    await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  });

  afterAll(async () => {
    await new Promise((resolve) => server.close(resolve));
    http.createServer = createServer;
  });

  it.each([
    ["a stated length", "Content-Length: 2", "{}"],
    ["no stated length", "Transfer-Encoding: chunked", "2\r\n{}\r\n0\r\n\r\n"],
  ])("still answers an h2c request whose body has %s", async (_, framing, wireBody) => {
    const head = [
      "POST /v1/chat/completions HTTP/1.1",
      "Host: 127.0.0.1",
      "Connection: Upgrade, HTTP2-Settings",
      "Upgrade: h2c",
      "HTTP2-Settings: AAEAAEAAAAIAAAAA",
      framing,
    ];
    const socket = net.connect(server.address().port, "127.0.0.1");
    socket.write(`${head.join("\r\n")}\r\n\r\n${wireBody}`);

    const reply = (await buffer(socket)).toString("latin1");

    expect(reply).toMatch(/^HTTP\/1\.1 200 /);
    expect(reply).toContain(JSON.stringify({ connection: "close", body: "{}" }));
  });
});
