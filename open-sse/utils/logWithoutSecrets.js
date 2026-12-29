import { REDACTED, maskBody, redactError, redactorFor, replaceTextDeep } from "./maskSecrets.cjs";

const LOG_METHODS = ["debug", "info", "warn", "error"];
const JSON_PARSE_ERROR_EXCERPT = /(?:\.{3})?"[\s\S]{0,40}?"(?:\.{3})?(?= is not valid JSON)/g;

const withoutParseErrorExcerpt = (text) => text.replace(JSON_PARSE_ERROR_EXCERPT, REDACTED);

function failSafeRedactor(sources) {
  const redactKnown = redactorFor(...sources);
  return (value) => {
    try {
      return maskBody(replaceTextDeep(redactKnown(value), withoutParseErrorExcerpt));
    } catch {
      return REDACTED;
    }
  };
}

export function logWithoutSecrets(log, ...sources) {
  if (!log) return null;
  const redact = failSafeRedactor(sources);
  return Object.fromEntries(
    LOG_METHODS.map((method) => [
      method,
      (...entries) => log[method]?.(...entries.map((entry) => redact(entry))),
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
