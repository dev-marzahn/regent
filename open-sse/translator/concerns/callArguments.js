import { isObject } from "./geminiValues.js";
import { safeParseJSON } from "./json.js";

function parsedObject(raw) {
  const parsed = safeParseJSON(raw, null);
  return isObject(parsed) ? parsed : null;
}

export function argumentsOfFinishedCall(raw) {
  return raw === undefined || raw === "" ? {} : parsedObject(raw);
}

export function isWholeBeforeError(call) {
  return parsedObject(call.function.arguments) !== null;
}
