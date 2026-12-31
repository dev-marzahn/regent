import { parseDataUri } from "./image.js";

const TEXT_MIME_RE = /^(text\/|application\/(json|xml|javascript|x-yaml|yaml|x-sh|csv|x-ndjson|sql|toml))|\+(json|xml)$/;

export const isTextType = (mime) => TEXT_MIME_RE.test(mime);

// Inline text for an OpenAI file part, or null when it isn't a text file
// (PDFs/binaries are left to each target's own document handling).
export function fileTextPart(part) {
  const file = part?.file;
  const data = file?.file_data;
  if (typeof data !== "string" || !data) return null;
  const parsed = parseDataUri(data);
  const isAddress = !parsed && data.includes(":");
  if (isAddress) return null;
  const mime = parsed?.mimeType || "";
  if (mime && !isTextType(mime)) return null;
  let text;
  try {
    text = Buffer.from(parsed ? parsed.base64 : data, "base64").toString("utf8");
  } catch {
    return null;
  }
  // No mime given: only accept payloads that decode as clean text.
  if (!mime && (text.includes("\0") || text.includes("�"))) return null;
  return fileText(file.filename, text);
}

export function fileText(filename, text) {
  const name = typeof filename === "string" && filename ? ` name="${filename.replace(/"/g, "'")}"` : "";
  return `<file${name}>\n${text}\n</file>`;
}
