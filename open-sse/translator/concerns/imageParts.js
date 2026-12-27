import { readInlineImage } from "./inlineImage.js";
import { IMAGE_LEFT_OUT } from "./leftOutImages.cjs";

function imagePart(image) {
  const inlineData = readInlineImage(image?.image_url?.url);
  return inlineData ? { inlineData } : { text: IMAGE_LEFT_OUT };
}

export function imageParts(images) {
  return Array.isArray(images) ? images.map(imagePart) : [];
}

export function splitImages(images) {
  const parts = imageParts(images);
  return {
    inlineImages: parts.flatMap(({ inlineData }) => inlineData ?? []),
    leftOutText: parts.map(({ text }) => text ?? "").join(""),
  };
}
