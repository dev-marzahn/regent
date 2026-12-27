import { encodeDataUri } from "./image.js";
import { readInlineImage } from "./inlineImage.js";

const MARKDOWN_SAFE_MIME_TYPE = /^image\/[\w.+-]+$/;
const LINK_PROTOCOLS = ["http:", "https:"];
const MARKDOWN_LINK_ESCAPES = { "(": "%28", ")": "%29", "\\": "%5C" };

export const embeddedImageMarkdown = (dataUri) => `\n![image](${dataUri})\n`;

function inlineImageMarkdown({ mimeType, data }) {
  return MARKDOWN_SAFE_MIME_TYPE.test(mimeType)
    ? embeddedImageMarkdown(encodeDataUri(mimeType, data))
    : "";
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
  const inlineImage = readInlineImage(address);
  return inlineImage ? inlineImageMarkdown(inlineImage) : linkedImageMarkdown(address);
}

export function imagesMarkdown(images) {
  return Array.isArray(images) ? images.map(imageMarkdown).join("") : "";
}
