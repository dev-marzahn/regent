import { once } from "node:events";
import { createServer } from "node:http";
import { buffer } from "node:stream/consumers";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { createGateway } from "../../../sealed-server/gateway.js";
import { generateKeyPair } from "../../../sealed-server/protocol.js";

async function listen(server) {
  await once(server.listen(0, "127.0.0.1"), "listening");
  return `http://127.0.0.1:${server.address().port}`;
}

function recordingServer(received, answer) {
  const record = async (incoming, response) => {
    const body = await buffer(incoming);
    const { method, url, headers } = incoming;
    const request = { method, url, headers, body };
    received.push(request);
    await answer(request, response);
  };
  return createServer((incoming, response) => {
    record(incoming, response).catch(() => response.destroy());
  });
}

async function forward(gateway, { method, url, headers, body }, response, tamper) {
  const { host: _host, connection: _connection, "content-length": _length, ...kept } = headers;
  const reply = await fetch(gateway + url, {
    method,
    headers: kept,
    body: method === "GET" ? undefined : body,
  });
  response.writeHead(reply.status, { "content-type": reply.headers.get("content-type") });
  if (tamper) response.end(tamper(Buffer.from(await reply.arrayBuffer())));
  else await pipeline(Readable.fromWeb(reply.body), response).catch(() => response.destroy());
}

export async function startEncryptedEndpoint() {
  const keys = await generateKeyPair();
  const seenByHost = [];
  const seenByModel = [];
  const endpoint = {
    publicKey: keys.publicKey,
    seenByHost,
    seenByModel,
    answerAsModel: null,
    answerAsHost: null,
    tamper: null,
    reset() {
      seenByHost.length = 0;
      seenByModel.length = 0;
      endpoint.answerAsModel = (_request, response) => response.end("{}");
      endpoint.answerAsHost = null;
      endpoint.tamper = null;
    },
    stop() {
      for (const server of [host, gateway, model]) {
        server.close();
        server.closeAllConnections();
      }
    },
  };
  endpoint.reset();

  const model = recordingServer(seenByModel, (request, response) =>
    endpoint.answerAsModel(request, response),
  );
  endpoint.modelUrl = `${await listen(model)}/v1`;
  const gateway = createGateway({
    privateKey: keys.privateKey,
    localServer: new URL(endpoint.modelUrl),
  });
  const gatewayUrl = await listen(gateway);
  const host = recordingServer(seenByHost, async (request, response) => {
    if (endpoint.answerAsHost?.(request, response)) return;
    await forward(gatewayUrl, request, response, endpoint.tamper);
  });
  endpoint.hostUrl = `${await listen(host)}/v1`;
  return endpoint;
}

export function sealedChunks(bytes) {
  const nonceLength = 32;
  const tagLength = 16;
  const chunks = [];
  let offset = nonceLength;
  while (offset < bytes.length) {
    const length = 4 + (bytes.readUInt32BE(offset) || tagLength);
    chunks.push(bytes.subarray(offset, offset + length));
    offset += length;
  }
  return { nonce: bytes.subarray(0, nonceLength), chunks };
}
