import { REDACTED, maskBody, redactError, redactorFor, replaceTextDeep } from "./maskSecrets.cjs";

const LOG_METHODS = ["debug", "info", "warn", "error"];
const JSON_PARSE_ERROR_EXCERPT = /(?:\.{3})?"[\s\S]{0,40}?"(?:\.{3})?(?= is not valid JSON)/g;
const EXCERPT_LENGTH = 200;

const withoutParseErrorExcerpt = (text) => text.replace(JSON_PARSE_ERROR_EXCERPT, REDACTED);

export function failSafeRedactor(sources) {
  const redactKnown = redactorFor(...sources);
  return (value) => {
    try {
      return maskBody(replaceTextDeep(redactKnown(value), withoutParseErrorExcerpt));
    } catch {
      return REDACTED;
    }
  };
}

export function excerptWithoutSecrets(text, ...sources) {
  const redacted = failSafeRedactor(sources)(text);
  const endOfLastMarker = redacted.lastIndexOf(REDACTED, EXCERPT_LENGTH - 1) + REDACTED.length;
  return redacted.slice(0, Math.max(EXCERPT_LENGTH, endOfLastMarker));
}

export function logWithoutSecrets(log, ...sources) {
  if (!log) return null;
  const redact = failSafeRedactor(sources);
  const redactEntry = (entry) =>
    entry instanceof Error ? redactError(entry, redact) : redact(entry);
  return Object.fromEntries(
    LOG_METHODS.map((method) => [
      method,
      (...entries) => log[method]?.(...entries.map(redactEntry)),
    ]),
  );
}

export async function runWithoutLeakingSecrets(log, sources, run) {
  try {
    return await run(logWithoutSecrets(log, ...sources));
  } catch (error) {
    throw redactError(error, failSafeRedactor(sources));
  }
}
