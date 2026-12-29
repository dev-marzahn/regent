import { FORMATS } from "../../translator/formats.js";
import { onlyErrorIn } from "../../utils/errorInReply.js";

const FORMATS_READ_AS_EMPTY_REPLY = new Set([FORMATS.CLAUDE, FORMATS.OLLAMA]);

const isReadAsEmptyReply = (format, sourceFormat) =>
  FORMATS_READ_AS_EMPTY_REPLY.has(format) ||
  (format === FORMATS.OPENAI_RESPONSES && sourceFormat === FORMATS.CLAUDE);

export function errorReplyFrom(body, format, { sourceFormat, replaysAsStream }) {
  const conversionLosesErrors = replaysAsStream || isReadAsEmptyReply(format, sourceFormat);
  const error = conversionLosesErrors && onlyErrorIn(body);
  if (!error) return null;
  return {
    type: "error",
    error: typeof error === "string" ? { message: error } : error,
    ...(body.request_id && { request_id: body.request_id }),
  };
}
