import { DEFAULT_ERROR_MESSAGES, ERROR_TYPES } from "../config/errorConfig.js";
import { HTTP_STATUS } from "../config/runtimeConfig.js";

const STATUS_BY_RESPONSES_ERROR = new Map([
  ["invalid_prompt", HTTP_STATUS.BAD_REQUEST],
  ["context_length_exceeded", HTTP_STATUS.BAD_REQUEST],
  ["cyber_policy", HTTP_STATUS.BAD_REQUEST],
  ["invalid_image", HTTP_STATUS.BAD_REQUEST],
  ["invalid_image_format", HTTP_STATUS.BAD_REQUEST],
  ["invalid_base64_image", HTTP_STATUS.BAD_REQUEST],
  ["invalid_image_url", HTTP_STATUS.BAD_REQUEST],
  ["invalid_image_mode", HTTP_STATUS.BAD_REQUEST],
  ["image_too_large", HTTP_STATUS.BAD_REQUEST],
  ["image_too_small", HTTP_STATUS.BAD_REQUEST],
  ["image_parse_error", HTTP_STATUS.BAD_REQUEST],
  ["image_content_policy_violation", HTTP_STATUS.BAD_REQUEST],
  ["image_file_too_large", HTTP_STATUS.BAD_REQUEST],
  ["unsupported_image_media_type", HTTP_STATUS.BAD_REQUEST],
  ["empty_image_file", HTTP_STATUS.BAD_REQUEST],
  ["failed_to_download_image", HTTP_STATUS.BAD_REQUEST],
  ["image_file_not_found", HTTP_STATUS.BAD_REQUEST],
  ["insufficient_quota", HTTP_STATUS.RATE_LIMITED],
  ["usage_limit_reached", HTTP_STATUS.RATE_LIMITED],
  ["server_error", HTTP_STATUS.BAD_GATEWAY],
  ["server_is_overloaded", HTTP_STATUS.SERVICE_UNAVAILABLE],
  ["slow_down", HTTP_STATUS.SERVICE_UNAVAILABLE],
]);

const isErrorStatus = (status) => Number.isInteger(status) && status >= 400 && status <= 599;

export function upstreamErrorStatus(...reported) {
  return reported.map(Number).find(isErrorStatus) ?? HTTP_STATUS.BAD_GATEWAY;
}

export function upstreamErrorMessage(error) {
  const message = error.message ?? error;
  return typeof message === "string" ? message : JSON.stringify(message);
}

const httpStatusWhere = (matches) =>
  Object.keys(ERROR_TYPES).find((status) => matches(ERROR_TYPES[status]));

const statusOfCode = (code) => httpStatusWhere((known) => known.code === code);
const statusOfType = (type) => httpStatusWhere((known) => known.type === type);

export function statusOfReportedError({ code, status, type }) {
  return upstreamErrorStatus(code, status, statusOfCode(code), statusOfType(type));
}

export function parseResponsesFailure(error) {
  if (!error) {
    const statusCode = HTTP_STATUS.BAD_GATEWAY;
    return { statusCode, message: DEFAULT_ERROR_MESSAGES[statusCode] };
  }
  const { code, status, type } = error;
  const statusCode = upstreamErrorStatus(
    STATUS_BY_RESPONSES_ERROR.get(code),
    code,
    statusOfCode(code),
    status,
    STATUS_BY_RESPONSES_ERROR.get(type),
    statusOfType(type),
  );
  return { statusCode, message: upstreamErrorMessage(error) };
}

export const isKnownResponsesError = (error) =>
  STATUS_BY_RESPONSES_ERROR.has(error?.code) || STATUS_BY_RESPONSES_ERROR.has(error?.type);
