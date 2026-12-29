import { onlyErrorIn } from "../../utils/errorInReply.js";
import { completionFromEvents } from "./sseToJsonHandler.js";
import { readsGeminiEvents } from "./unaskedStream.js";

export function replyFromList(list, { model, targetFormat, keepImages }) {
  if (onlyErrorIn(list)) return list;
  if (!readsGeminiEvents(targetFormat)) return null;
  return completionFromEvents(list, model, targetFormat, { keepImages });
}
