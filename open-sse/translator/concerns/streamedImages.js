import { parseDataUri } from "./image.js";
import { IMAGE_LEFT_OUT } from "./leftOutImages.cjs";

const PADDED_BASE64 = /^[A-Za-z0-9+/]+={0,2}$/;

const padBase64 = (data) => data.padEnd(Math.ceil(data.length / 4) * 4, "=");

function readInlineImage(image) {
  const parsed = parseDataUri(image?.image_url?.url);
  if (!parsed?.mimeType.startsWith("image/")) return null;
  const data = padBase64(parsed.base64.replace(/\s/g, ""));
  return PADDED_BASE64.test(data) ? { mimeType: parsed.mimeType, data } : null;
}

function streamedImagePart(image) {
  const inlineData = readInlineImage(image);
  return inlineData ? { inlineData } : { text: IMAGE_LEFT_OUT };
}

export function streamedImageParts(images) {
  return Array.isArray(images) ? images.map(streamedImagePart) : [];
}

export function splitStreamedImages(images) {
  const parts = streamedImageParts(images);
  return {
    inlineImages: parts.flatMap(({ inlineData }) => inlineData ?? []),
    leftOutText: parts.map(({ text }) => text ?? "").join(""),
  };
}
