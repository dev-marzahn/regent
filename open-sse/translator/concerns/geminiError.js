import { ERROR_TYPES } from "../../config/errorConfig.js";
import { upstreamErrorMessage, upstreamErrorStatus } from "../../utils/providerError.js";

const GOOGLE_STATUS = {
  400: "INVALID_ARGUMENT",
  401: "UNAUTHENTICATED",
  403: "PERMISSION_DENIED",
  404: "NOT_FOUND",
  429: "RESOURCE_EXHAUSTED",
  500: "INTERNAL",
  502: "UNAVAILABLE",
  503: "UNAVAILABLE",
  504: "DEADLINE_EXCEEDED",
};

const httpStatusWhere = (matches) =>
  Object.keys(ERROR_TYPES).find((status) => matches(ERROR_TYPES[status]));

export function toGeminiError(error) {
  const code = upstreamErrorStatus(
    error.code,
    error.status,
    httpStatusWhere((known) => known.code === error.code),
    httpStatusWhere((known) => known.type === error.type),
  );
  return {
    code,
    message: upstreamErrorMessage(error),
    status: GOOGLE_STATUS[code] ?? (code < 500 ? "FAILED_PRECONDITION" : "INTERNAL"),
  };
}
