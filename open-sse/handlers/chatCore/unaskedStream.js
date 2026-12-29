import { embeddedImageMarkdown } from "../../translator/concerns/imageMarkdown.js";
import { toOpenAIUsage } from "../../translator/concerns/usage.js";
import { FORMATS } from "../../translator/formats.js";
import { initState, translateResponse } from "../../translator/index.js";
import { GEMINI_FINISH } from "../../translator/schema/index.js";

const isClaudeEvent = (event) =>
  event?.type === "message_start" || event?.type === "content_block_start";

const claudeEventToChatChunks = (event, state) =>
  translateResponse(FORMATS.CLAUDE, FORMATS.OPENAI, event, state);

const unwrapped = (event) => event?.response ?? event;

const isGeminiEvent = (event) => Array.isArray(unwrapped(event)?.candidates);

export function withBlockedPromptAsFinish(reply) {
  const isBlockedPrompt = reply.promptFeedback?.blockReason && !reply.candidates?.length;
  return isBlockedPrompt
    ? { ...reply, candidates: [{ finishReason: GEMINI_FINISH.SAFETY }] }
    : reply;
}

function withImagesAsMarkdown(chunk) {
  const [choice] = chunk.choices;
  if (!choice.delta.images) return chunk;
  const content = choice.delta.images
    .map(({ image_url: { url } }) => embeddedImageMarkdown(url))
    .join("");
  return { ...chunk, choices: [{ ...choice, delta: { content } }] };
}

function geminiEventToChatChunks(event, state, keepImages) {
  const reply = withBlockedPromptAsFinish(unwrapped(event));
  const translated = translateResponse(FORMATS.GEMINI, FORMATS.OPENAI, reply, state);
  const chunks = keepImages ? translated : translated.map(withImagesAsMarkdown);
  const usage = toOpenAIUsage(reply.usageMetadata ?? event.usageMetadata, "gemini");
  return usage ? [...chunks, { usage }] : chunks;
}

const CLAUDE_STREAM = { isOwnEvent: isClaudeEvent, toChatChunks: claudeEventToChatChunks };
const GEMINI_STREAM = { isOwnEvent: isGeminiEvent, toChatChunks: geminiEventToChatChunks };
const STREAM_BY_FORMAT = {
  [FORMATS.CLAUDE]: CLAUDE_STREAM,
  [FORMATS.GEMINI]: GEMINI_STREAM,
  [FORMATS.GEMINI_CLI]: GEMINI_STREAM,
  [FORMATS.ANTIGRAVITY]: GEMINI_STREAM,
  [FORMATS.VERTEX]: GEMINI_STREAM,
};

export const readsGeminiEvents = (format) => STREAM_BY_FORMAT[format] === GEMINI_STREAM;

const isChatChunk = (event) => Array.isArray(event?.choices);

export function streamedFormat(events, declaredFormat) {
  const declared = STREAM_BY_FORMAT[declaredFormat];
  if (!declared) return FORMATS.OPENAI;
  return events.some(isChatChunk) && !events.some(declared.isOwnEvent)
    ? FORMATS.OPENAI
    : declaredFormat;
}

export function chatChunkReader(format, model, keepImages) {
  const stream = STREAM_BY_FORMAT[format];
  if (!stream) return (chunk) => [chunk];
  const state = { ...initState(FORMATS.OPENAI), model };
  return (event) => stream.toChatChunks(event, state, keepImages);
}
