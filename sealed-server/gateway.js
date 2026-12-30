import { once } from "node:events";
import { createServer, request } from "node:http";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { openRequest, responseWith, SEALED_REQUEST_TYPE } from "./protocol.js";

const MAX_BODY_BYTES = 256 * 1024 * 1024;
const PATHS_WITHOUT_PROMPTS = /^[^?]*\/(models(\?.*)?|health)$/;
const FORWARDED_HEADERS = [
  "accept",
  "anthropic-beta",
  "anthropic-version",
  "authorization",
  "x-api-key",
];

function errorResponse(status, type, code, message) {
  return Response.json({ error: { message, type, param: null, code } }, { status });
}

const refusal = (status, code, message) =>
  errorResponse(status, "invalid_request_error", code, message);

function localTarget(localServer, requestTarget) {
  const isPath = requestTarget.startsWith("/");
  const requested = URL.parse(isPath ? localServer.origin + requestTarget : requestTarget);
  if (!requested) return null;
  const target = new URL(localServer);
  target.pathname = requested.pathname;
  target.search = requested.search;
  return target;
}

function forwardedHeaders(headers) {
  return Object.fromEntries(
    FORWARDED_HEADERS.filter((name) => headers[name]).map((name) => [name, headers[name]]),
  );
}

async function callLocalServer(target, options, body) {
  const call = request(target, { ...options, agent: false });
  call.on("error", () => {});
  try {
    const [reply] = await once(call.end(body), "response");
    return responseWith(reply.statusCode, reply.headers["content-type"], Readable.toWeb(reply));
  } catch {
    return errorResponse(
      503,
      "server_error",
      "local_server_unreachable",
      "The decryption server got no answer from the local server.",
    );
  }
}

async function readBody(incoming) {
  const chunks = [];
  let size = 0;
  for await (const chunk of incoming.iterator({ destroyOnReturn: false })) {
    size += chunk.length;
    if (size > MAX_BODY_BYTES) return null;
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

async function answer(incoming, { privateKey, localServer, signal }) {
  const { method } = incoming;
  const target = localTarget(localServer, incoming.url);
  if (!target) return refusal(400, "invalid_request_address", "The request's address isn't valid.");
  const headers = forwardedHeaders(incoming.headers);

  if (method === "GET" && PATHS_WITHOUT_PROMPTS.test(target.pathname + target.search)) {
    return callLocalServer(target, { method, headers, signal });
  }
  if (method !== "POST" || incoming.headers["content-type"] !== SEALED_REQUEST_TYPE) {
    return refusal(
      400,
      "request_not_encrypted",
      "The request wasn't encrypted. This server only takes encrypted requests.",
    );
  }

  const sealedBody = await readBody(incoming);
  if (!sealedBody) return refusal(413, "request_too_large", "The request is too large.");

  let opened;
  try {
    opened = await openRequest(privateKey, sealedBody);
  } catch {
    return refusal(
      400,
      "request_not_decryptable",
      "The request couldn't be decrypted with this server's key. Check that the public key belongs to this server.",
    );
  }
  headers["content-type"] = "application/json";
  headers["content-length"] = opened.body.length;
  const reply = await callLocalServer(target, { method, headers, signal }, opened.body);
  return opened.sealResponse(reply);
}

async function respond(incoming, outgoing, settings) {
  const cancelled = new AbortController();
  outgoing.on("close", () => cancelled.abort());
  try {
    const reply = await answer(incoming, { ...settings, signal: cancelled.signal });
    outgoing.writeHead(reply.status, {
      ...Object.fromEntries(reply.headers),
      "x-accel-buffering": "no",
    });
    await pipeline(reply.body ?? [], outgoing);
  } catch {
    if (!cancelled.signal.aborted) console.error("A reply broke off before its end.");
    outgoing.destroy();
  }
}

export function createGateway(settings) {
  return createServer((incoming, outgoing) => void respond(incoming, outgoing, settings));
}
