import { encodeDataUri, parseDataUri } from "./image.js";

const IMAGE_MIME_TYPE = /^image\/[\w.+-]+$/;
const BASE64 = /^[A-Za-z0-9+/]+={0,2}$/;
const LINK_PROTOCOLS = ["http:", "https:"];
const MARKDOWN_LINK_ESCAPES = { "(": "%28", ")": "%29", "\\": "%5C" };

export const embeddedImageMarkdown = (dataUri) => `\n![image](${dataUri})\n`;

function inlineImageMarkdown({ mimeType, base64 }) {
  const data = base64.replace(/\s/g, "");
  const isImage = IMAGE_MIME_TYPE.test(mimeType) && BASE64.test(data);
  return isImage ? embeddedImageMarkdown(encodeDataUri(mimeType, data)) : "";
}

function linkedImageMarkdown(address) {
  if (!URL.canParse(address)) return "";
  const { protocol, href } = new URL(address);
  if (!LINK_PROTOCOLS.includes(protocol)) return "";
  const target = href.replace(/[()\\]/g, (character) => MARKDOWN_LINK_ESCAPES[character]);
  return `\n[image](${target})\n`;
}

function imageMarkdown(image) {
  const address = image?.image_url?.url;
  if (typeof address !== "string") return "";
  const inlineImage = parseDataUri(address);
  return inlineImage ? inlineImageMarkdown(inlineImage) : linkedImageMarkdown(address);
}

export function imagesMarkdown(images) {
  return Array.isArray(images) ? images.map(imageMarkdown).join("") : "";
}
