import { FORMATS } from "../../translator/formats.js";

const GEMINI_PATH = "/v1beta/models/";
const OLLAMA_CHAT_PATH = "/v1/api/chat";

export const isGeminiEndpoint = (endpoint) => Boolean(endpoint?.includes(GEMINI_PATH));

const isOllamaEndpoint = (endpoint) => Boolean(endpoint?.includes(OLLAMA_CHAT_PATH));

const GEMINI_FAMILY = new Set([FORMATS.GEMINI, FORMATS.GEMINI_CLI, FORMATS.ANTIGRAVITY]);

export const isGeminiFamilyClient = (sourceFormat, endpoint) =>
  GEMINI_FAMILY.has(sourceFormat) || isGeminiEndpoint(endpoint);

export const clientReadsImages = (sourceFormat, endpoint) =>
  sourceFormat === FORMATS.ANTIGRAVITY || isGeminiEndpoint(endpoint) || isOllamaEndpoint(endpoint);
