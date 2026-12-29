import { OPENAI_BLOCK, RESPONSES_ITEM } from "../translator/schema/index.js";
import { hasFailed } from "./failedToolResult.js";

const TEXT_KEYS = ["result", "output", "content", "text"];
const TEXT_BLOCK_TYPES = [OPENAI_BLOCK.TEXT, RESPONSES_ITEM.INPUT_TEXT];

export function geminiContents(body) {
  const contents = body.request?.contents ?? body.contents;
  return Array.isArray(contents) ? contents : null;
}

export function geminiToolTexts(contents, originalNames) {
  return contents
    .flatMap((content) => (Array.isArray(content?.parts) ? content.parts : []))
    .map((part) => part?.functionResponse)
    .filter((functionResponse) => functionResponse && !hasFailed(functionResponse))
    .flatMap((functionResponse) => {
      const { name } = functionResponse;
      const toolName = originalNames?.get(name) ?? name;
      return outputTexts(functionResponse, "response").map((text) => ({ ...text, toolName }));
    });
}

function outputTexts(holder, key) {
  const value = holder[key];
  if (typeof value === "string") return [{ holder, key }];
  if (!value || typeof value !== "object") return [];
  if (reportsError(value)) return [];
  const keys = Array.isArray(value) ? textItemIndexes(value) : TEXT_KEYS;
  return keys.flatMap((childKey) => outputTexts(value, childKey));
}

function textItemIndexes(list) {
  return [...list.keys()].filter((index) => !isOtherBlock(list[index]));
}

function reportsError(value) {
  return Boolean(value.error) || value.isError === true;
}

function isOtherBlock(item) {
  return Boolean(item?.type) && !TEXT_BLOCK_TYPES.includes(item.type);
}
