// Strip multimodal content blocks a model cannot read, BEFORE translation.
// Driven by getCapabilitiesForModel: vision/audioInput/pdf. Replaces removed
// media with a short text placeholder so messages never become empty.
import { FORMATS } from "../formats.js";
import { CLAUDE_BLOCK, RESPONSES_ITEM } from "../schema/index.js";
import { chatPartsFrom } from "./attachmentParts.js";
import { idsOfCallBlocks } from "./toolBlocks.js";

// Placeholder text inserted where a media block was removed.
// Current turn: explain the active model can't read what the user just sent.
const PLACEHOLDER_CURRENT = {
  vision: "[image omitted: model has no vision support]",
  audioInput: "[audio omitted: model has no audio support]",
  pdf: "[file omitted: model has no document support]",
};
// Earlier turns: neutral (a combo may route to a different model each turn).
const PLACEHOLDER_PREV = {
  vision: "[Previous image omitted from context.]",
  audioInput: "[Previous audio omitted from context.]",
  pdf: "[Previous file omitted from context.]",
};
const ph = (cap, isLast) => (isLast ? PLACEHOLDER_CURRENT : PLACEHOLDER_PREV)[cap];

// Map gemini inlineData/fileData mime prefix -> capability it requires.
function capForMime(mime) {
  if (typeof mime !== "string") return null;
  if (mime.startsWith("image/")) return "vision";
  if (mime.startsWith("audio/")) return "audioInput";
  if (mime === "application/pdf") return "pdf";
  return null;
}

// OpenAI chat content block -> required capability (null = plain text/other, keep).
function capForOpenAIBlock(block) {
  const t = block?.type;
  if (t === "image_url" || t === "image") return "vision";
  if (t === "input_audio" || t === "audio_url") return "audioInput";
  if (t === "file") return "pdf";
  return null;
}

// Claude content block -> required capability.
function capForClaudeBlock(block) {
  const t = block?.type;
  if (t === "image") return "vision";
  if (t === "document") return "pdf";
  return null;
}

// Filter an array of content blocks; drop unsupported, inject one placeholder per kind.
// isLast = block belongs to the current user turn (picks the explanatory placeholder).
function filterBlocks(blocks, capOf, caps, isLast) {
  const removed = new Set();
  const out = [];
  for (const block of blocks) {
    const cap = capOf(block);
    if (cap && caps[cap] === false) { removed.add(cap); continue; }
    out.push(block);
  }
  for (const cap of removed) out.push({ type: "text", text: ph(cap, isLast) });
  return out;
}

// OpenAI / OpenAI-compatible chat messages[].content[].
function stripOpenAI(body, caps, targetFormat) {
  if (!Array.isArray(body.messages)) return;
  const convertedCalls = targetFormat === FORMATS.OPENAI ? idsOfCallBlocks(body.messages) : new Set();
  const answersConvertedCall = (block) =>
    block?.type === CLAUDE_BLOCK.TOOL_RESULT && convertedCalls.has(block.tool_use_id);
  const claudeTakesNoDocuments = targetFormat === FORMATS.CLAUDE && caps.pdf === false;
  const last = body.messages.length - 1;
  body.messages.forEach((msg, i) => {
    if (caps.vision === false) {
      if (Array.isArray(msg.images)) delete msg.images;
      if (Array.isArray(msg.experimental_attachments)) {
        msg.experimental_attachments = msg.experimental_attachments.filter(
          (a) => !(a?.contentType?.startsWith("image/") || (typeof a?.url === "string" && a.url.startsWith("data:image/")))
        );
      }
      if (Array.isArray(msg.attachments)) {
        msg.attachments = msg.attachments.filter(
          (a) => !(a?.contentType?.startsWith("image/") || (typeof a?.url === "string" && a.url.startsWith("data:image/")))
        );
      }
    }
    if (!Array.isArray(msg.content)) return;
    const readable = (blocks) => filterBlocks(blocks, capForOpenAIBlock, caps, i === last);
    const readableInChatParts = (blocks) => readable(blocks.flatMap(documentInChatParts));
    if (msg.content.some(answersConvertedCall)) {
      msg.content = withReadableResults(readableInChatParts(msg.content), readableInChatParts);
    } else {
      msg.content = claudeTakesNoDocuments ? readableInChatParts(msg.content) : readable(msg.content);
    }
  });
}

const documentInChatParts = (block) =>
  block?.type === CLAUDE_BLOCK.DOCUMENT ? chatPartsFrom(block) : block;

const withReadableResults = (blocks, readable) =>
  blocks.map((block) =>
    block?.type === CLAUDE_BLOCK.TOOL_RESULT && Array.isArray(block.content)
      ? { ...block, content: readable(block.content) }
      : block,
  );

// Claude messages[].content[].
function stripClaude(body, caps, targetFormat) {
  if (!Array.isArray(body.messages)) return;
  const last = body.messages.length - 1;
  body.messages.forEach((msg, i) => {
    if (!Array.isArray(msg.content)) return;
    const readable = (blocks) => filterBlocks(blocks, capForClaudeBlock, caps, i === last);
    msg.content = readable(msg.content);
    if (targetFormat === FORMATS.CLAUDE) return;
    msg.content = withReadableResults(msg.content, readable);
  });
}

function withoutUnsupportedResponsesParts(parts, caps, isCurrent) {
  const removed = new Set();
  const kept = parts.filter((b) => {
    const cap = b?.type === "input_image" ? "vision" : b?.type === "input_file" ? "pdf" : null;
    if (cap && caps[cap] === false) { removed.add(cap); return false; }
    return true;
  });
  return [...kept, ...[...removed].map((cap) => ({ type: "input_text", text: ph(cap, isCurrent) }))];
}

const isToolOutput = (item) =>
  item?.type === RESPONSES_ITEM.FUNCTION_CALL_OUTPUT || item?.type === RESPONSES_ITEM.CUSTOM_TOOL_CALL_OUTPUT;

function stripResponses(body, caps, targetFormat) {
  if (!Array.isArray(body.input)) return;
  const last = body.input.length - 1;
  const firstTrailingOutput = body.input.findLastIndex((item) => !isToolOutput(item)) + 1;
  const firstCurrent = Math.min(last, firstTrailingOutput);
  const outputCaps = targetFormat === FORMATS.OPENAI_RESPONSES ? { ...caps, pdf: true } : caps;

  body.input = body.input.map((item, i) => {
    const isCurrent = i >= firstCurrent;
    if (Array.isArray(item.content)) {
      return { ...item, content: withoutUnsupportedResponsesParts(item.content, caps, isCurrent) };
    }
    if (isToolOutput(item) && Array.isArray(item.output)) {
      return { ...item, output: withoutUnsupportedResponsesParts(item.output, outputCaps, isCurrent) };
    }
    return item;
  });
}

// Gemini / gemini-cli contents[].parts[] (inlineData / fileData by mime).
function stripGeminiParts(contents, caps) {
  if (!Array.isArray(contents)) return;
  const last = contents.length - 1;
  contents.forEach((c, i) => {
    if (!Array.isArray(c.parts)) return;
    const removed = new Set();
    c.parts = c.parts.filter((p) => {
      const mime = p?.inlineData?.mimeType || p?.fileData?.mimeType;
      const cap = capForMime(mime);
      if (cap && caps[cap] === false) { removed.add(cap); return false; }
      return true;
    });
    for (const cap of removed) c.parts.push({ text: ph(cap, i === last) });
  });
}

/**
 * Remove media blocks the model can't read, in-place on the source-format body.
 * @param {object} body - request body (source format)
 * @param {string} sourceFormat - one of FORMATS
 * @param {object} caps - capabilities from getCapabilitiesForModel
 * @returns {boolean} true if anything was stripped-eligible (cap false for some modality)
 */
export function stripUnsupportedModalities(body, sourceFormat, caps, targetFormat) {
  if (!body || !caps) return false;
  // Fast exit: model supports everything we'd strip.
  if (caps.vision !== false && caps.audioInput !== false && caps.pdf !== false) return false;

  switch (sourceFormat) {
    case FORMATS.OPENAI:
    case FORMATS.OLLAMA:
    case FORMATS.KIRO:
    case FORMATS.CURSOR:
    case FORMATS.COMMANDCODE:
      stripOpenAI(body, caps, targetFormat);
      break;
    case FORMATS.CLAUDE:
      stripClaude(body, caps, targetFormat);
      break;
    case FORMATS.OPENAI_RESPONSES:
    case FORMATS.OPENAI_RESPONSE:
    case FORMATS.CODEX:
      stripResponses(body, caps, targetFormat);
      break;
    case FORMATS.GEMINI:
    case FORMATS.GEMINI_CLI:
    case FORMATS.VERTEX:
      stripGeminiParts(body.contents, caps);
      break;
    case FORMATS.ANTIGRAVITY:
      stripGeminiParts(body?.request?.contents, caps);
      break;
    default:
      stripOpenAI(body, caps, targetFormat);
  }
  return true;
}
