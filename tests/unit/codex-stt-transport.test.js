import { it, expect, vi, afterEach, onTestFinished } from "vite-plus/test";
import { createServer } from "node:http";
import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import https from "node:https";
import { access, mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { proxyAwareFetch } from "../../open-sse/utils/proxyFetch.js";
import { transcribeCodex, codexHttpFetch } from "../../open-sse/handlers/codexStt.js";
import { convertAudio, readBounded } from "../../open-sse/handlers/codexSttAudio.js";

vi.mock("../../open-sse/handlers/codexSttAudio.js", async (importOriginal) => {
  const original = await importOriginal();
  return { ...original, convertAudio: vi.fn(original.convertAudio) };
});

function wav(seconds = 0.02) {
  const pcm = Buffer.alloc(Math.floor(48000 * seconds) * 4);
  const b = Buffer.alloc(44 + pcm.length); b.write("RIFF"); b.writeUInt32LE(b.length - 8, 4); b.write("WAVEfmt ", 8);
  b.writeUInt32LE(16, 16); b.writeUInt16LE(1, 20); b.writeUInt16LE(2, 22); b.writeUInt32LE(48000, 24); b.writeUInt32LE(192000, 28); b.writeUInt16LE(4, 32); b.writeUInt16LE(16, 34); b.write("data", 36); b.writeUInt32LE(pcm.length, 40); return b;
}
function form(extra = {}) {
  const f = new FormData(); f.set("model", "cx/transcribe"); f.set("file", new File([wav()], "input.wav", { type: "audio/wav" }));
  for (const [k,v] of Object.entries(extra)) f.set(k,v); return f;
}
const credentials = { authType: "oauth", accessToken: "test-token", providerSpecificData: { workspaceId: "test-account", baseUrl: "https://untrusted.invalid" } };
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllEnvs(); });

async function createTempDir(prefix) {
  const dir = await mkdtemp(join(tmpdir(), prefix));
  onTestFinished(() => rm(dir, { recursive: true, force: true }));
  return dir;
}
function observeTempDirs(observedDirs, onCreated) {
  return async (prefix) => {
    const dir = await mkdtemp(prefix);
    observedDirs.push(dir);
    if (onCreated) await onCreated(dir);
    return dir;
  };
}

it("converts real stereo 48k WAV to mono24k PCM16 and removes temporary files", { tags: ["kind/ffmpeg", "feature/providers"] }, async () => {
  const isolatedRoot = await createTempDir("regent-codex-stt-test-");
  const observedDirs = [];
  let unrelatedDir;
  const result = Buffer.from(
    await (
      await convertAudio(new File([wav()], "in.wav"), new AbortController().signal, {
        tempRoot: isolatedRoot,
        makeTempDir: observeTempDirs(observedDirs, async () => {
          unrelatedDir = await createTempDir("regent-codex-stt-");
        }),
      })
    ).arrayBuffer(),
  );
  expect(result.toString("ascii", 0, 4)).toBe("RIFF");
  expect(result.readUInt16LE(22)).toBe(1);
  expect(result.readUInt32LE(24)).toBe(24000);
  expect(result.readUInt16LE(34)).toBe(16);
  expect(observedDirs).toHaveLength(1);
  expect(dirname(observedDirs[0])).toBe(isolatedRoot);
  expect(basename(observedDirs[0])).toMatch(/^regent-codex-stt-/);
  await expect(access(observedDirs[0])).rejects.toMatchObject({
    code: "ENOENT",
  });
  expect(await readdir(isolatedRoot)).toEqual([]);
  await expect(access(unrelatedDir)).resolves.toBeUndefined();
});
it("rejects malformed and overlong audio and cleans up", { tags: ["kind/ffmpeg", "feature/providers"] }, async () => {
  const isolatedRoot = await createTempDir("regent-codex-stt-test-");
  const observedMalformed = [];
  const observedOverlong = [];
  await expect(
    convertAudio(new File(["invalid"], "in.wav"), new AbortController().signal, {
      tempRoot: isolatedRoot,
      makeTempDir: observeTempDirs(observedMalformed),
    }),
  ).rejects.toMatchObject({ status: 400 });
  await expect(
    convertAudio(new File([wav(121)], "in.wav"), new AbortController().signal, {
      tempRoot: isolatedRoot,
      makeTempDir: observeTempDirs(observedOverlong),
    }),
  ).rejects.toMatchObject({ status: 400 });
  expect(observedMalformed).toHaveLength(1);
  expect(dirname(observedMalformed[0])).toBe(isolatedRoot);
  expect(observedOverlong).toHaveLength(1);
  expect(dirname(observedOverlong[0])).toBe(isolatedRoot);
  expect(await readdir(isolatedRoot)).toEqual([]);
});
it("sends only the converted file and projects upstream metadata out of the response through a local relay", async () => {
  const converted = new Blob(["converted audio"]);
  vi.mocked(convertAudio).mockResolvedValueOnce(converted).mockResolvedValueOnce(converted);
  let observed;
  const server = createServer((req, res) => {
    const chunks = []; req.on("data", (c) => chunks.push(c));
    req.on("end", () => {
      observed = { headers: req.headers, body: Buffer.concat(chunks) };
      res.setHeader("Content-Type", "application/json"); res.end(JSON.stringify({ text: "hello", account: "private", segments: [{ start: 0 }] }));
    });
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  try {
    const result = await transcribeCodex({ formData: form(), credentials, proxyOptions: { vercelRelayUrl: `http://127.0.0.1:${server.address().port}` } });
    expect(result.success).toBe(true); expect(await result.response.json()).toEqual({ text: "hello" });
    const text = await transcribeCodex({ formData: form({ response_format: "text" }), credentials, proxyOptions: { vercelRelayUrl: `http://127.0.0.1:${server.address().port}` } });
    expect(await text.response.text()).toBe("hello");
    expect(text.response.headers.get("content-type")).toContain("text/plain");
    expect(observed.headers["x-relay-target"]).toBe("https://chatgpt.com"); expect(observed.headers["x-relay-path"]).toBe("/backend-api/transcribe");
    expect(observed.headers.authorization).toBe("Bearer test-token"); expect(observed.headers["chatgpt-account-id"]).toBe("test-account");
    const body = observed.body.toString("latin1"); expect(body.match(/Content-Disposition/g)).toHaveLength(1); expect(body).toContain('name="file"'); expect(body).not.toContain('name="model"');
    expect(body).toContain("\r\n\r\nconverted audio\r\n"); expect(body).not.toContain("RIFF");
  } finally { await new Promise((r) => server.close(r)); }
});
it("keeps abort wired after direct response headers", async () => {
  const source = new PassThrough(); source.statusCode = 200; source.headers = {};
  const req = new EventEmitter(); req.end = () => queueMicrotask(() => callback(source));
  let callback;
  vi.spyOn(https, "request").mockImplementation((_url, _opts, cb) => { callback = cb; return req; });
  const controller = new AbortController();
  const response = await codexHttpFetch("https://chatgpt.com", { body: Buffer.from("test"), headers: {}, signal: controller.signal });
  const reading = response.text(); controller.abort();
  await expect(reading).rejects.toBeDefined(); expect(source.destroyed).toBe(true);
});
it("uses canonical NO_PROXY and strict unresolved-pool semantics on the direct adapter", async () => {
  vi.stubEnv("HTTPS_PROXY", "http://127.0.0.1:1"); vi.stubEnv("NO_PROXY", "chatgpt.com");
  const directFetch = vi.fn(async () => new Response("direct"));
  expect(await (await proxyAwareFetch("https://chatgpt.com/test", { directFetch, strictTls: true })).text()).toBe("direct");
  expect(directFetch).toHaveBeenCalledTimes(1);
  await expect(proxyAwareFetch("https://chatgpt.com/test", { directFetch, strictTls: true }, { strictProxy: true, proxyPoolId: "inactive" })).rejects.toMatchObject({ code: "PROXY_UNAVAILABLE" });
  expect(directFetch).toHaveBeenCalledTimes(1);
});
it("rejects unsupported fields/formats and oversized uploads before transport", async () => {
  for (const extra of [{ prompt: "context" }, { language: "en" }, { response_format: "srt" }, { "timestamp_granularities[]": "word" }]) {
    expect((await transcribeCodex({ formData: form(extra), credentials })).status).toBe(400);
  }
  const f = form(); f.set("file", new File([Buffer.alloc(25 * 1024 * 1024 + 1)], "large.wav"));
  expect((await transcribeCodex({ formData: f, credentials })).status).toBe(413);
});
it("bounds streaming reads and cancels aborts while waiting for body chunks", async () => {
  const controller = new AbortController();
  const stream = new ReadableStream({ start(c) { c.enqueue(new Uint8Array(5)); } });
  await expect(readBounded(stream, 4, controller.signal)).rejects.toMatchObject({ status: 413 });
  const hanging = new ReadableStream(); const pending = readBounded(hanging, 10, controller.signal); controller.abort();
  await expect(pending).rejects.toBeDefined();
});
it("reports a dead account proxy as a connection-local failure, not an account failure", async () => {
  vi.mocked(convertAudio).mockResolvedValueOnce(new Blob(["converted audio"]));
  // Strict proxy on a port nothing listens on: refused before anything is sent.
  const result = await transcribeCodex({ formData: form(), credentials, proxyOptions: { connectionProxyEnabled: true, connectionProxyUrl: "http://127.0.0.1:1", strictProxy: true } });
  expect(result.status).toBe(503);
  expect(result.local).toBe("connection");
});
