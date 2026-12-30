import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import { generateKeyPair } from "../../sealed-server/protocol.js";
import { startEncryptedEndpoint } from "./helpers/encryptedEndpoint.js";

vi.mock("@/dashboardGuard", () => ({ isLocalRequest: () => true }));

const folder = fs.mkdtempSync(path.join(os.tmpdir(), "regent-encrypted-check-"));
let endpoint, otherKey, db, nodes, node, providers, checkBeforeSaving, checkSaved;
let testSingleConnection;

beforeAll(async () => {
  vi.stubEnv("DATA_DIR", folder);
  delete global._dbAdapter;
  vi.resetModules();
  db = await import("@/lib/db/index.js");
  nodes = await import("@/app/api/provider-nodes/route.js");
  node = await import("@/app/api/provider-nodes/[id]/route.js");
  providers = await import("@/app/api/providers/route.js");
  ({ POST: checkBeforeSaving } = await import("@/app/api/provider-nodes/validate/route.js"));
  ({ POST: checkSaved } = await import("@/app/api/providers/validate/route.js"));
  ({ testSingleConnection } = await import("@/app/api/providers/[id]/test/testUtils.js"));
  ({ publicKey: otherKey } = await generateKeyPair());
  endpoint = await startEncryptedEndpoint();
});

afterAll(() => {
  endpoint.stop();
  global._dbAdapter?.instance?.close?.();
  delete global._dbAdapter;
  vi.unstubAllEnvs();
  fs.rmSync(folder, { recursive: true, force: true });
});

beforeEach(() => endpoint.reset());

const request = (method, body) =>
  new Request("http://localhost/api", { method, body: JSON.stringify(body) });
const details = (fields) => ({
  name: "Box",
  prefix: "box",
  apiType: "chat",
  baseUrl: endpoint.hostUrl,
  ...fields,
});
const create = (fields) => nodes.POST(request("POST", details(fields)));
const created = async (fields) => (await (await create(fields)).json()).node;
const update = (id, fields) =>
  node.PUT(request("PUT", details(fields)), { params: Promise.resolve({ id }) });
const addAccount = (provider, name) =>
  providers.POST(request("POST", { provider, name, apiKey: `invented-${name}` }));

const TYPES = ["openai-compatible", "anthropic-compatible", "custom-embedding"];

describe.each(TYPES)("the public key of %s", (type) => {
  const accountKeys = async (id) =>
    (await db.getProviderConnections({ provider: id })).map(
      ({ providerSpecificData }) => providerSpecificData.encryptionPublicKey,
    );
  const shownKey = async (id) =>
    (await (await nodes.GET()).json()).nodes.find((shown) => shown.id === id).encryptionPublicKey;

  it("reaches the accounts an endpoint has and those added later, until it is removed", async () => {
    const { id } = await created({ type, encryptionPublicKey: endpoint.publicKey });
    await addAccount(id, "first");
    expect(await shownKey(id)).toBe(endpoint.publicKey);
    expect(await accountKeys(id)).toEqual([endpoint.publicKey]);

    expect((await update(id, { encryptionPublicKey: otherKey })).status).toBe(200);
    await addAccount(id, "second");
    await update(id, { name: "Renamed" });
    expect(await shownKey(id)).toBe(otherKey);
    const keysInUse = await accountKeys(id);
    expect(new Set(keysInUse)).toEqual(new Set([otherKey]));

    await update(id, { encryptionPublicKey: "" });
    expect(await shownKey(id)).toBeUndefined();
    expect(await accountKeys(id)).toEqual(keysInUse.map(() => undefined));
  });

  it("is refused when it isn't a public key", async () => {
    const { id } = await created({ type, encryptionPublicKey: otherKey });
    for (const encryptionPublicKey of ["not a key", `${otherKey}=`, otherKey.slice(1), null, 7]) {
      for (const reply of [
        await create({ type, encryptionPublicKey }),
        await update(id, { encryptionPublicKey }),
        await checkBeforeSaving(
          request("POST", { type, baseUrl: endpoint.hostUrl, apiKey: "k", encryptionPublicKey }),
        ),
      ]) {
        expect(reply.status).toBe(400);
        expect(await reply.json()).toEqual({
          error: expect.stringContaining("public key of 43 characters"),
          keyProblem: "invalid",
        });
      }
    }
    expect(await shownKey(id)).toBe(otherKey);
  });
});

const answerJson = (status, value) => (_request, response) => {
  response.writeHead(status, { "content-type": "application/json" });
  response.end(JSON.stringify(value));
  return true;
};

const beforeSaving = async (fields) => {
  const body = { baseUrl: endpoint.hostUrl, apiKey: "invented", modelId: "m", ...fields };
  return (await checkBeforeSaving(request("POST", body))).json();
};
const whenSaved = async (fields) => {
  const { id } = await created(fields);
  return (await checkSaved(request("POST", { provider: id, apiKey: "invented" }))).json();
};

const PATHS = [
  ["openai-compatible", "chat", "/v1/chat/completions"],
  ["openai-compatible", "responses", "/v1/responses"],
  ["anthropic-compatible", undefined, "/v1/messages"],
  ["custom-embedding", undefined, "/v1/embeddings"],
];

const answerWithMessage = answerJson(200, { type: "message", role: "assistant", content: [] });

describe.each([
  ["before it is saved", beforeSaving, []],
  ["once it is saved", whenSaved, ["anthropic-compatible"]],
])("the check of an encrypted endpoint %s", (_when, check, typesAskedForAReply) => {
  it.each(PATHS)("passes for %s (%s) with the server's own key", async (type, apiType, url) => {
    endpoint.answerAsModel = answerWithMessage;

    const result = await check({ type, apiType, encryptionPublicKey: endpoint.publicKey });

    expect(result.valid).toBe(true);
    const [{ body, ...request }] = endpoint.seenByModel;
    expect(request).toMatchObject({ method: "POST", url });
    const asksForAReply = JSON.parse(body).max_tokens === 1;
    expect(asksForAReply).toBe(typesAskedForAReply.includes(type));
    if (!asksForAReply) expect(body.toString()).toBe("{}");
  });

  it.each(PATHS)("fails for %s (%s) with another server's key", async (type, apiType) => {
    const result = await check({ type, apiType, encryptionPublicKey: otherKey });

    expect(result.valid).toBe(false);
    expect(result.error).toContain("the public key belongs to another server");
    expect(endpoint.seenByModel).toEqual([]);
  });

  it.each([
    [401, "API key unauthorized"],
    [503, "Server error - try again later"],
    [404, "The server didn't decrypt the request (404)"],
    [200, "The server's reply wasn't encrypted"],
  ])("fails when the host answers %i itself", async (status, message) => {
    endpoint.answerAsHost = answerJson(status, null);

    const result = await check({
      type: "openai-compatible",
      encryptionPublicKey: endpoint.publicKey,
    });

    expect(result).toMatchObject({ valid: false, error: expect.stringContaining(message) });
  });

  it("encrypts the test request it falls back to when the server lists no models", async () => {
    const listsNoModels = ({ url }, response) =>
      url.endsWith("/models") && answerJson(404, {})(null, response);
    for (const type of TYPES) {
      endpoint.reset();
      endpoint.answerAsHost = listsNoModels;

      await check({ type, encryptionPublicKey: endpoint.publicKey });

      const posts = endpoint.seenByHost.filter(({ method }) => method === "POST");
      expect(posts.length).toBeGreaterThan(0);
      for (const { headers } of posts) {
        expect(headers["content-type"]).toBe("application/vnd.regent.sealed-request");
      }
    }
  });
});

describe("keyProblem in the check before saving", () => {
  it("tells another server's key from any other failure", async () => {
    const result = await beforeSaving({
      type: "openai-compatible",
      encryptionPublicKey: otherKey,
    });
    expect(result.keyProblem).toBe("undecryptable");
  });

  it.each([
    [200, "unencrypted"],
    [401, undefined],
    [404, undefined],
    [503, undefined],
  ])("when the host answers %i itself is %s", async (status, keyProblem) => {
    endpoint.answerAsHost = answerJson(status, null);
    const result = await beforeSaving({
      type: "openai-compatible",
      encryptionPublicKey: endpoint.publicKey,
    });
    expect(result.keyProblem).toBe(keyProblem);
  });
});

it.each([
  ["anthropic-compatible", "/messages", "/v1/messages"],
  ["custom-embedding", "/embeddings/", "/v1/embeddings"],
])("the check of %s takes a base URL that ends in %s", async (type, ending, url) => {
  const baseUrl = endpoint.hostUrl + ending;

  await beforeSaving({ type, baseUrl, encryptionPublicKey: endpoint.publicKey });

  expect(endpoint.seenByModel[0]).toMatchObject({ method: "POST", url });
});

describe("the connection test of an account on an encrypted endpoint", () => {
  const testAccount = async (fields) => {
    const { id: provider } = await created(fields);
    const { connection } = await (await addAccount(provider, "first")).json();
    return testSingleConnection(connection.id);
  };
  const CHAT_PATHS = PATHS.filter(([type]) => type !== "custom-embedding");

  it.each(CHAT_PATHS)("passes for %s (%s) with the server's own key", async (type, apiType) => {
    endpoint.answerAsModel = answerWithMessage;

    const result = await testAccount({ type, apiType, encryptionPublicKey: endpoint.publicKey });

    expect(result).toMatchObject({ valid: true, error: null });
  });

  it.each(CHAT_PATHS)("fails for %s (%s) with another server's key", async (type, apiType) => {
    const result = await testAccount({ type, apiType, encryptionPublicKey: otherKey });

    expect(result.valid).toBe(false);
    expect(result.error).toContain("the public key belongs to another server");
    expect(endpoint.seenByModel).toEqual([]);
  });
});

it("an endpoint with no key is checked without a decryption server", async () => {
  endpoint.answerAsHost = answerJson(200, { data: [] });

  expect(await beforeSaving({ type: "openai-compatible" })).toEqual({ valid: true });
  expect(await whenSaved({ type: "openai-compatible" })).toEqual({ valid: true, error: null });
  expect(endpoint.seenByHost.map(({ method }) => method)).toEqual(["GET", "GET"]);
});
