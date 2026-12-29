import { onlyErrorIn } from "../../utils/errorInReply.js";
import { parseSSEToOpenAIResponse } from "./sseToJsonHandler.js";
import { readsGeminiEvents } from "./unaskedStream.js";

const withoutError = (chunk) => ({ ...chunk, error: undefined });

export function replyFromList(list, { model, targetFormat, keepImages }) {
  if (onlyErrorIn(list)) return list;
  if (!readsGeminiEvents(targetFormat)) return null;
  return parseSSEToOpenAIResponse(list.map(withoutError), model, targetFormat, { keepImages });
}
