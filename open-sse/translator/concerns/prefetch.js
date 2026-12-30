// Pre-fetch remote image URLs into base64 BEFORE translation, for target
// formats whose upstream providers cannot fetch remote URLs themselves
// (they require inline base64). Runs on the source-format body.
import { FORMATS } from "../formats.js";
import { CLAUDE_BLOCK } from "../schema/index.js";
import { chatText, imageAddress, isImagePart, leftOutNote } from "./attachmentParts.js";
import { fetchImageAsBase64, isWebAddress } from "./image.js";

// Targets that require inline base64 images (cannot accept remote URLs).
const TARGETS_NEED_BASE64 = new Set([
  FORMATS.GEMINI, FORMATS.GEMINI_CLI, FORMATS.VERTEX,
  FORMATS.ANTIGRAVITY, FORMATS.OLLAMA, FORMATS.KIRO,
  FORMATS.COMMANDCODE,
]);

const MAX_DOWNLOADS_AT_ONCE = 6;

function limitedTo(maxAtOnce, run) {
  const waiting = [];
  let free = maxAtOnce;

  return async (...args) => {
    if (free > 0) free--;
    else await new Promise((start) => waiting.push(start));
    try {
      return await run(...args);
    } finally {
      const startNext = waiting.shift();
      if (startNext) startNext();
      else free++;
    }
  };
}

const base64In =(dataUri) => dataUri.slice(dataUri.indexOf(",") + 1);

function withInlineData(part, { url, mimeType }) {
  if (part.source) {
    return { ...part, source: { type: "base64", media_type: mimeType, data: base64In(url) } };
  }
  const isString = typeof part.image_url === "string";
  return { ...part, image_url: isString ? url : { ...part.image_url, url } };
}

async function withInlineImage(part, load) {
  if (part?.type === CLAUDE_BLOCK.TOOL_RESULT && Array.isArray(part.content)) {
    return { ...part, content: await withInlineImages(part.content, load) };
  }
  const address = isImagePart(part) ? imageAddress(part) : null;
  if (!isWebAddress(address)) return part;
  const image = await load(address);
  return image ? withInlineData(part, image) : chatText(leftOutNote(part));
}

const withInlineImages = (parts, load) =>
  Promise.all(parts.map((part) => withInlineImage(part, load)));

async function withInlineTurn(turn, load) {
  const copy = { ...turn };
  for (const field of ["content", "output"]) {
    if (Array.isArray(copy[field])) copy[field] = await withInlineImages(copy[field], load);
  }
  return copy;
}

async function withInlineGeminiFile(part, load) {
  const uri = part?.fileData?.fileUri;
  const image = isWebAddress(uri) ? await load(uri) : null;
  if (!image) return part;
  const { fileData: _link, ...rest } = part;
  return { ...rest, inlineData: { mimeType: image.mimeType, data: base64In(image.url) } };
}

async function withInlineGeminiFiles(request, load) {
  if (!Array.isArray(request?.contents)) return request;
  const contents = await Promise.all(
    request.contents.map(async (content) =>
      Array.isArray(content?.parts)
        ? {
            ...content,
            parts: await Promise.all(content.parts.map((part) => withInlineGeminiFile(part, load))),
          }
        : content,
    ),
  );
  return { ...request, contents };
}

/**
 * Replace remote image URLs with base64 data when the target needs inline data.
 * No-op when target accepts remote URLs (e.g. openai, claude) or body has none.
 * @returns {Promise<number>} count of images converted
 */
export async function prefetchRemoteImages(body, sourceFormat, targetFormat, options = {}) {
  if (!body || !TARGETS_NEED_BASE64.has(targetFormat)) return 0;

  let converted = 0;
  const fetches = new Map();
  const download = limitedTo(MAX_DOWNLOADS_AT_ONCE, fetchImageAsBase64);
  const load = async (url) => {
    if (!fetches.has(url)) fetches.set(url, download(url, options));
    const image = await fetches.get(url);
    if (image) converted++;
    return image;
  };

  switch (sourceFormat) {
    case FORMATS.GEMINI:
    case FORMATS.GEMINI_CLI:
    case FORMATS.VERTEX:
      Object.assign(body, await withInlineGeminiFiles(body, load));
      break;
    case FORMATS.ANTIGRAVITY:
      body.request = await withInlineGeminiFiles(body.request, load);
      break;
    default:
      for (const field of ["messages", "input"]) {
        if (!Array.isArray(body[field])) continue;
        body[field] = await Promise.all(body[field].map((turn) => withInlineTurn(turn, load)));
      }
  }
  return converted;
}
