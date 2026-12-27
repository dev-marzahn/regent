import { parseDataUri } from "./image.js";

const PADDED_BASE64 = /^[A-Za-z0-9+/]+={0,2}$/;

const padBase64 = (data) => data.padEnd(Math.ceil(data.length / 4) * 4, "=");

export function readInlineImage(address) {
  const parsed = parseDataUri(address);
  if (!parsed?.mimeType.startsWith("image/")) return null;
  const data = padBase64(parsed.base64.replace(/\s/g, ""));
  return PADDED_BASE64.test(data) ? { mimeType: parsed.mimeType, data } : null;
}
