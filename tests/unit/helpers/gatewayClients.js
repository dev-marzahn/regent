import * as db from "@/lib/db/index.js";
import { handleChat } from "../../../src/sse/handlers/chat.js";
import * as geminiRoute from "../../../src/app/api/v1beta/models/[...path]/route.js";
import * as ollamaRoute from "../../../src/app/api/v1/api/chat/route.js";

export const API_KEY = "invented-account-key";
export const CLAUDE_MODEL = "anthropic/claude-opus-5-5";
export const OLLAMA_MODEL = "ollama/gpt-oss:20b";
export const GEMINI_MODEL = "gemini/gemini-3.8-flash";
export const CHAT_MODEL = "gates/gate-model";
export const RESPONSES_MODEL = "gates-responses/gate-model";
export const COMBO = "gate-combo";

const MESSAGES = [{ role: "user", content: "Open gate 2" }];
export const CONTENTS = [{ role: "user", parts: [{ text: "Open gate 2" }] }];

export const post = (path, body, headers = {}) =>
  new Request(`http://localhost${path}`, {
    method: "POST",
    headers: { "content-type": "application/json", ...headers },
    body: JSON.stringify(body),
  });

export const askAsChat = (model, stream) =>
  handleChat(post("/v1/chat/completions", { model, stream, messages: MESSAGES }));
export const askAsClaude = (model, stream) =>
  handleChat(post("/v1/messages", { model, stream, max_tokens: 100, messages: MESSAGES }));
export const askAsResponses = (model, stream) =>
  handleChat(post("/v1/responses", { model, stream, input: "Open gate 2" }));
export const askAsOllama = (model, stream) =>
  ollamaRoute.POST(post("/v1/api/chat", { model, stream, messages: MESSAGES }));
export function askAsGemini(model, stream) {
  const path = `${model}:${stream ? "streamGenerateContent" : "generateContent"}`;
  return geminiRoute.POST(post(`/v1beta/models/${path}`, { contents: CONTENTS }), {
    params: Promise.resolve({ path: path.split("/") }),
  });
}
export const askAsAntigravity = (model, stream) =>
  handleChat(
    post(
      "/v1/chat/completions",
      { model, userAgent: "antigravity", request: { contents: CONTENTS } },
      { accept: stream ? "text/event-stream" : "application/json" },
    ),
  );

export const CLIENTS_WITH_REPLAYED_JSON = [
  ["chat", askAsChat],
  ["Claude", askAsClaude],
  ["Responses", askAsResponses],
  ["Gemini", askAsGemini],
  ["Ollama", askAsOllama],
];
export const CLIENTS = [...CLIENTS_WITH_REPLAYED_JSON, ["Antigravity", askAsAntigravity]];

export const ENDS_NORMALLY = /"(stop|end_turn|STOP|completed)"|"done":true/;

export const jsonObjectsIn = (text) =>
  [...text.matchAll(/^(?:data: )?(\{.+)$/gm)].map(([, json]) => JSON.parse(json));
export const errorsIn = (objects) =>
  objects
    .map((object) => object.error ?? object.response?.error ?? (object.type === "error" && object))
    .filter(Boolean);
export const messagesOf = (errors) => errors.map((error) => error.message ?? error);

export async function addAccounts() {
  await db.updateSettings({ requireApiKey: false });
  const account = { authType: "apikey", name: "first", apiKey: API_KEY };
  for (const provider of ["anthropic", "ollama", "gemini"]) {
    await db.createProviderConnection({ ...account, provider });
  }
  for (const [apiType, prefix] of [
    ["chat", "gates"],
    ["responses", "gates-responses"],
  ]) {
    const provider = `openai-compatible-${apiType}-gates`;
    const node = {
      type: "openai-compatible",
      name: prefix,
      prefix,
      apiType,
      baseUrl: "http://provider.invalid/v1",
    };
    await db.createProviderNode({ id: provider, ...node });
    await db.createProviderConnection({ ...account, provider, providerSpecificData: node });
  }
}

export async function useCombo(...models) {
  for (const { id } of await db.getCombos()) await db.deleteCombo(id);
  await db.createCombo({ name: COMBO, models });
}
