// Shared Utils - Export all
export { cn } from "./cn";
export * as api from "./api";
export { getProviderIconSrc, markProviderIconMissing, resolveProviderIconId } from "./providerIcon";
export { parseSearchQuery, matchesSearch, filterModelsByQuery } from "./modelSearchFilter";

import { v4 as uuidv4 } from "uuid";

/**
 * Generate unique ID (UUID v4)
 * @returns {string} UUID v4 string
 */
export const generateId = uuidv4;

/**
 * Extract error code from error message (401, 429, 503...)
 * @param {string} lastError - Error message
 * @returns {string|null} Error code or null
 */
export function getErrorCode(lastError) {
  if (!lastError) return null;
  const match = lastError.replace(URL_REST_OR_PATH, " ").replace(NAMED_PORT, " ").match(STATUS_OUTSIDE_HOST_AND_PORT);
  return match ? match[0] : "ERR";
}

const URL_REST_OR_PATH = /(?<!http)\/[^\s"'<>]+/gi;
const NAMED_PORT = /(?<![a-z])port["']?\s*[=:]?\s*\d+/gi;
const STATUS_OUTSIDE_HOST_AND_PORT =
  /(?<=^|[^\w:-]|[^\w\]:][:-]|(?<![a-z\d-])(?:status|code|error|http)+[:-])[45]\d{2}(?!\w|[\w-]*\.\w)/i;

/**
 * Get relative time string (e.g. "5 min ago")
 * @param {string} isoDate - ISO date string
 * @returns {string} Relative time
 */
export function getRelativeTime(isoDate) {
  if (!isoDate) return "";
  const diff = Date.now() - new Date(isoDate).getTime();
  const mins = Math.floor(diff / 60000);
  if (mins < 1) return "just now";
  if (mins < 60) return `${mins}m ago`;
  const hours = Math.floor(mins / 60);
  if (hours < 24) return `${hours}h ago`;
  const days = Math.floor(hours / 24);
  return `${days}d ago`;
}

