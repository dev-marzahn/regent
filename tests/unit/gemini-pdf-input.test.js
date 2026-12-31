import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import { settleRequestBackgroundWork } from "./helpers/requestBackgroundWork.js";

const execute = vi.hoisted(() => vi.fn());

vi.mock("@/lib/usageDb.js", async () =>
  (await import("./helpers/requestBackgroundWork.js")).usageDbWithoutStorage(),
);
vi.mock("../../open-sse/executors/index.js", () => ({
  getExecutor: () => ({ noAuth: true, execute }),
}));

const realFetch = globalThis.fetch;
await import("../../open-sse/utils/proxyFetch.js");
const { handleChatCore } = await import("../../open-sse/handlers/chatCore.js");
const { getCapabilitiesForModel, setCatalogSource, setCustomCapsSource } =
  await import("../../open-sse/providers/capabilities.js");
const { augmentModelsWithCapacityAdapter } =
  await import("../../open-sse/services/capacityAdapter.js");
const { reorderByCapabilities } = await import("../../open-sse/services/combo.js");

afterAll(() => {
  globalThis.fetch = realFetch;
});

const PDF = "JVBERi0xLjQKJcfsj6IKNSAwIG9iago8PC9MZW5ndGg=";
const ARCHIVE = "UEsDBBQAAAAIAAAAIQD/////AAECAwQFBgcICQ==";
const NOTES = "retries: 3";

const PDF_TYPE = "application/pdf";
const DOCX_TYPE = "application/vnd.openxmlformats-officedocument.wordprocessingml.document";
const ODT_TYPE = "application/vnd.oasis.opendocument.text";
const ZIP_TYPE = "application/zip";

const pdf = { name: "report.pdf", type: PDF_TYPE, data: PDF };
const docx = { name: "report.docx", type: DOCX_TYPE, data: ARCHIVE };
const odt = { name: "report.odt", type: ODT_TYPE, data: ARCHIVE };
const zip = { name: "report.zip", type: ZIP_TYPE, data: ARCHIVE };
const yaml = {
  name: "settings.yaml",
  type: "application/x-yaml",
  data: Buffer.from(NOTES).toString("base64"),
};

const dataUri = ({ type, data }) => `data:${type};base64,${data}`;
const claudeDocument = ({ name, type, data }) => ({
  type: "document",
  title: name,
  source: { type: "base64", media_type: type, data },
});
const chatFile = (file) => ({
  type: "file",
  file: { filename: file.name, file_data: dataUri(file) },
});
const responsesFile = (file) => ({
  type: "input_file",
  filename: file.name,
  file_data: dataUri(file),
});

const chatMessage = (part) => ({
  messages: [{ role: "user", content: [{ type: "text", text: "Read this" }, part] }],
});
const chatResult = (part) => ({
  messages: [
    { role: "user", content: "Read this" },
    {
      role: "assistant",
      content: null,
      tool_calls: [{ id: "call_1", type: "function", function: { name: "read", arguments: "{}" } }],
    },
    { role: "tool", tool_call_id: "call_1", content: [part] },
  ],
});
const claudeResult = (part) => ({
  messages: [
    { role: "user", content: "Read this" },
    { role: "assistant", content: [{ type: "tool_use", id: "call_1", name: "read", input: {} }] },
    { role: "user", content: [{ type: "tool_result", tool_use_id: "call_1", content: [part] }] },
  ],
});
const responsesMessage = (part) => ({
  input: [{ type: "message", role: "user", content: [part] }],
});
const responsesResult = (output) => ({
  input: [
    { type: "message", role: "user", content: "Read this" },
    { type: "function_call", call_id: "call_1", name: "read", arguments: "{}" },
    { type: "function_call_output", call_id: "call_1", output: [output] },
  ],
});

const requests = [
  ["a chat client's message", "openai", (file) => chatMessage(chatFile(file))],
  ["a chat client's tool result", "openai", (file) => chatResult(chatFile(file))],
  ["a Claude client's message", "claude", (file) => chatMessage(claudeDocument(file))],
  ["a Claude client's tool result", "claude", (file) => claudeResult(claudeDocument(file))],
  [
    "a Responses client's message",
    "openai-responses",
    (file) => responsesMessage(responsesFile(file)),
  ],
  [
    "a Responses client's tool output",
    "openai-responses",
    (file) => responsesResult(responsesFile(file)),
  ],
];

async function sentTo([provider, model], sourceFormat, body) {
  await handleChatCore({
    body: { ...body, model, stream: false },
    modelInfo: { provider, model },
    credentials: { apiKey: "invented-key", accessToken: "invented-token", projectId: "demo" },
    sourceFormatOverride: sourceFormat,
    connectionId: "test-connection",
  });
  return JSON.stringify(execute.mock.lastCall[0].body);
}

beforeEach(() => {
  execute.mockReset().mockImplementation(async () => ({
    response: Response.json({ error: { message: "Refused" } }, { status: 400 }),
    url: "https://provider.example",
    headers: {},
  }));
});
afterEach(async () => {
  setCatalogSource(null);
  setCustomCapsSource(null);
  await settleRequestBackgroundWork();
});

const takePdfs = [
  ["gemini", "gemini-4-carbon"],
  ["vertex", "gemini-3.1-pro-preview"],
  ["gemini-cli", "gemini-2.5-pro"],
  ["antigravity", "gemini-3.7-flash-high"],
  ["google-ai-plan", "gemini-flash-lite-latest"],
  ["openrouter", "google/gemini-3.8-flash"],
  ["vercel-ai-gateway", "google/gemini-2.5-flash"],
  ["bazaarlink", "gemini-3-flash-preview"],
  ["perplexity-agent", "google/gemini-3.1-pro-preview"],
];
const takeNoPdfs = [
  ["github", "gemini-4-hydrogen"],
  ["opencode-zen", "gemini-3.8-flash"],
  ["kilocode", "google/gemini-2.5-pro"],
];

describe.each(requests)("In %s", (_place, sourceFormat, requestWith) => {
  it.each(takePdfs)("a PDF reaches %s's %s once, as a PDF", async (...target) => {
    const sent = await sentTo(target, sourceFormat, requestWith(pdf));

    expect(sent.split(PDF)).toHaveLength(2);
    expect(sent).toContain(PDF_TYPE);
    expect(sent).not.toMatch(/left out|omitted/);
  });

  it.each(takePdfs)("a .docx becomes a note for %s's %s", async (...target) => {
    const sent = await sentTo(target, sourceFormat, requestWith(docx));

    expect(sent).toContain("report.docx");
    expect(sent).toContain("left out");
    expect(sent).not.toContain(ARCHIVE);
  });

  it.each(["gemini", "vertex"])("Office files reach Gemini 4 Hydrogen on %s", async (provider) => {
    for (const file of [docx, odt]) {
      const sent = await sentTo([provider, "gemini-4-hydrogen"], sourceFormat, requestWith(file));

      expect(sent).toContain(ARCHIVE);
      expect(sent).toContain(file.type);
      expect(sent).not.toContain("left out");
    }
  });

  it.each([
    ["antigravity", "gemini-4-hydrogen", docx],
    ["google-ai-plan", "gemini-4-hydrogen", docx],
    ["gemini", "gemini-4-hydrogen", zip],
    ["vertex", "gemini-4-hydrogen", zip],
  ])("%s's %s gets a note for a file it isn't documented to read", async (...row) => {
    const [provider, model, file] = row;
    const sent = await sentTo([provider, model], sourceFormat, requestWith(file));

    expect(sent).toContain("left out");
    expect(sent).not.toContain(ARCHIVE);
  });

  it("a text file of a type Gemini doesn't list reaches it as text", async () => {
    const sent = await sentTo(["gemini", "gemini-3.8-flash"], sourceFormat, requestWith(yaml));

    expect(sent).toContain(NOTES);
    expect(sent).not.toContain("application/x-yaml");
  });
});

describe("A file sent without its type", () => {
  const untypedChatFile = ({ name, data }) =>
    chatMessage({ type: "file", file: { filename: name, file_data: data } });
  const untypedResponsesFile = ({ name, data }) =>
    responsesMessage({ type: "input_file", filename: name, file_data: data });
  const linkedFile = (file_url) => responsesMessage({ type: "input_file", file_url });
  const octetStream = (file) => ({ ...file, type: "application/octet-stream" });
  const unnamed = (file) => ({ ...file, name: undefined });
  const blankType = (file) => chatMessage(chatFile({ ...file, type: "" }));
  const JPEG = "/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAgGBgcGBQg=";
  const photo = { name: "photo.jfif", data: JPEG };

  const openrouter = ["openrouter", "google/gemini-3.8-flash"];
  const bazaarlink = ["bazaarlink", "gemini-3-flash-preview"];
  const perplexity = ["perplexity-agent", "google/gemini-3.1-pro-preview"];
  const gemini = ["gemini", "gemini-3.8-flash"];
  const hydrogen = ["gemini", "gemini-4-hydrogen"];

  it.each([
    ["a .docx as base64", perplexity, "openai-responses", untypedResponsesFile(docx)],
    ["a zip as base64", openrouter, "openai", untypedChatFile(zip)],
    ["a zip as base64", bazaarlink, "openai", untypedChatFile(zip)],
    ["a zip named .pdf", openrouter, "openai", untypedChatFile({ ...zip, name: "report.pdf" })],
    ["a zip without a name", hydrogen, "openai", untypedChatFile(unnamed(zip))],
    ["a zip as an octet stream", hydrogen, "openai", chatMessage(chatFile(octetStream(zip)))],
    [
      "a zip named .pdf with a blank type",
      openrouter,
      "openai",
      blankType({ ...zip, name: "report.pdf" }),
    ],
    [
      "a Claude document",
      openrouter,
      "claude",
      chatMessage(claudeDocument({ ...docx, type: undefined })),
    ],
  ])("%s becomes a note for %s", async (_file, target, sourceFormat, body) => {
    const sent = await sentTo(target, sourceFormat, body);

    expect(sent).toContain("left out");
    expect(sent).not.toContain(ARCHIVE);
  });

  it.each([
    [perplexity, "openai-responses", untypedResponsesFile(pdf)],
    [openrouter, "openai", untypedChatFile(unnamed(pdf))],
    [gemini, "openai", untypedChatFile(pdf)],
    [gemini, "openai", chatMessage(chatFile(octetStream(pdf)))],
    [gemini, "claude", chatMessage(claudeDocument(octetStream(pdf)))],
    [gemini, "openai", blankType(pdf)],
    [openrouter, "openai", blankType(unnamed(pdf))],
  ])("a PDF reaches %s from a %s client as a PDF", async (target, sourceFormat, body) => {
    const sent = await sentTo(target, sourceFormat, body);

    expect(sent.split(PDF)).toHaveLength(2);
    expect(sent).toContain(PDF_TYPE);
    expect(sent).not.toContain("left out");
  });

  it("a .docx reaches Gemini 4 Hydrogen as a .docx", async () => {
    const sent = await sentTo(hydrogen, "openai", untypedChatFile(docx));

    expect(sent).toContain(ARCHIVE);
    expect(sent).toContain(DOCX_TYPE);
  });

  it.each([untypedChatFile(yaml), blankType(yaml)])(
    "a text file reaches Gemini as text",
    async (body) => {
      expect(await sentTo(gemini, "openai", body)).toContain(NOTES);
    },
  );

  it("an image with an extension Regent doesn't know reaches Gemini as an image", async () => {
    const sent = await sentTo(gemini, "openai", untypedChatFile(photo));

    expect(sent).toContain(JPEG);
    expect(sent).toContain("image/jpeg");
  });

  it.each(["https://files.example/a.docx", "https://files.example/a.zip?name=a.pdf"])(
    "a link to %s becomes a note without the link",
    async (link) => {
      const sent = await sentTo(perplexity, "openai-responses", linkedFile(link));

      expect(sent).toContain("left out");
      expect(sent).not.toContain("files.example");
    },
  );

  it.each([
    "https://files.example/a.pdf?download=1",
    "https://files.example/pdf/2301.12345",
    "https://files.example/notes.txt",
  ])("a link to %s goes out", async (link) => {
    expect(await sentTo(perplexity, "openai-responses", linkedFile(link))).toContain(link);
  });
});

describe("A PDF for a provider that isn't documented to take one", () => {
  it.each(takeNoPdfs)("becomes a note for %s's %s", async (...target) => {
    const sent = await sentTo(target, "openai", chatMessage(chatFile(pdf)));

    expect(sent).toContain("file omitted");
    expect(sent).not.toContain(PDF);
  });

  it.each([
    ["github", "gemini-4-hydrogen"],
    ["gemini", "gemini-2.5-flash-image"],
  ])("becomes a note for %s's %s even if the synced catalog lists PDF input", async (...target) => {
    setCatalogSource({ getModalities: () => ({ pdf: true }), getLimits: () => null });
    const sent = await sentTo(target, "openai", chatMessage(chatFile(pdf)));

    expect(sent).toContain("file omitted");
    expect(sent).not.toContain(PDF);
  });

  it("reaches a custom model whose owner declared PDF input", async () => {
    setCustomCapsSource({ getDeclaredCaps: () => ({ pdf: true }) });
    const target = ["openai-compatible-demo", "gemini-3.8-flash"];

    expect(await sentTo(target, "openai", chatMessage(chatFile(pdf)))).toContain(PDF);
  });
});

describe("Which Gemini models read a PDF", () => {
  const readsPdf = ([provider, model]) => getCapabilitiesForModel(provider, model).pdf;

  it.each([
    ["gemini", "gemini-3.1-flash-image"],
    ["vertex", "gemini-3-pro-image"],
    ["antigravity", "gemini-pro-agent"],
    ["antigravity", "gemini-4-hydrogen-xhigh(xhigh)"],
    ["openrouter", "google/gemini-2.5-flash:free"],
    ["openrouter", "~google/gemini-helium-latest"],
    ["vercel-ai-gateway", "google/gemini-4-neon-fast"],
    ["vercel-ai-gateway", "google/gemini-3-flash-batch"],
  ])("%s's %s does", (...target) => {
    expect(readsPdf(target)).toBe(true);
  });

  it.each([
    "gemini-3-pro-image",
    "gemini-3.1-flash-image-preview",
    "gemini-2.5-flash-preview-tts",
    "gemini-3.1-flash-tts-preview",
    "gemini-2.5-flash-native-audio-preview-09-17",
    "gemini-3.1-flash-live-preview",
    "gemini-3.5-transcribe-live",
    "gemini-embedding-001",
    "gemini-2.0-flash",
  ])("the Gemini API's %s doesn't", (model) => {
    expect(readsPdf(["gemini", model])).toBe(false);
  });
});

describe("A combo with a PDF in the current turn", () => {
  it.each([
    "gemini/gemini-3.8-flash",
    "gc/gemini-2.5-pro",
    "ag/gemini-4-argon-high",
    "gaip/gemini-4-neon",
    "vx/gemini-4-argon",
    "vercel/google/gemini-3.6-flash",
    "bzl/gemini-3.1-pro-preview",
    "openrouter/google/gemini-4-carbon",
    "pplx-agent/google/gemini-3.1-pro-preview",
    "gemini-4-hydrogen",
  ])("tries %s before a step that reads none", (step) => {
    const withoutPdf = "gh/gemini-3.8-flash";

    expect(reorderByCapabilities([withoutPdf, step], new Set(["pdf"]))).toEqual([step, withoutPdf]);
  });
});

describe("A single model with a PDF in the current turn", () => {
  const fallback = "anthropic/claude-opus-5-5";
  const settings = { capacityAdapter: { pdf: { enabled: true, models: [fallback] } } };
  const triedFor = (model) => augmentModelsWithCapacityAdapter([model], ["pdf"], settings);

  it("is tried alone when it reads PDFs, also without its provider", () => {
    expect(triedFor("gemini-4-hydrogen")).toEqual(["gemini-4-hydrogen"]);
    expect(triedFor("gc/gemini-2.5-pro")).toEqual(["gc/gemini-2.5-pro"]);
  });

  it("comes after the fallback model when it reads none", () => {
    expect(triedFor("gemini-2.0-flash")).toEqual([fallback, "gemini-2.0-flash"]);
  });
});
