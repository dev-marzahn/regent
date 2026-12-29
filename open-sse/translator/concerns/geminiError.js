import { statusOfReportedError, upstreamErrorMessage } from "../../utils/providerError.js";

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

export function toGeminiError(error) {
  const code = statusOfReportedError(error);
  return {
    code,
    message: upstreamErrorMessage(error),
    status: GOOGLE_STATUS[code] ?? (code < 500 ? "FAILED_PRECONDITION" : "INTERNAL"),
  };
}
