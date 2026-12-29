import { FORMATS } from "../../translator/formats.js";
import { onlyErrorIn } from "../../utils/errorInReply.js";

const FORMATS_READ_AS_EMPTY_REPLY = new Set([FORMATS.CLAUDE, FORMATS.OLLAMA]);

export function errorReplyFrom(body, format, { replaysAsStream }) {
  const conversionLosesErrors = replaysAsStream || FORMATS_READ_AS_EMPTY_REPLY.has(format);
  const error = conversionLosesErrors && onlyErrorIn(body);
  if (!error) return null;
  return {
    type: "error",
    error: typeof error === "string" ? { message: error } : error,
    ...(body.request_id && { request_id: body.request_id }),
  };
}
