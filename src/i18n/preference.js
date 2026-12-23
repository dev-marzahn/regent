import {
  DEFAULT_LOCALE,
  LOCALES,
  LOCALE_COOKIE,
  RIGHT_TO_LEFT_LOCALES,
  normalizeLocale,
} from "./config.js";

const LOCALE_STORAGE_KEY = "regent.locale";
const LEGACY_LOCALE_STORAGE_KEY = "9router.locale";

const SAVED_IN = {
  cookieName: LOCALE_COOKIE,
  storageKeys: [LOCALE_STORAGE_KEY, LEGACY_LOCALE_STORAGE_KEY],
};
const DOCUMENT_LOCALES = {
  locales: LOCALES,
  rightToLeft: RIGHT_TO_LEFT_LOCALES,
  fallback: DEFAULT_LOCALE,
  legacyNames: { zh: normalizeLocale("zh") },
};

function selfContainedReadSavedLocale({ cookieName, storageKeys }) {
  const prefix = `${cookieName}=`;
  const cookie = document.cookie.split(";").map((part) => part.trim())
    .find((part) => part.startsWith(prefix));
  try {
    if (cookie) return decodeURIComponent(cookie.slice(prefix.length));
    return storageKeys.map((key) => window.localStorage.getItem(key)).find((saved) => saved !== null);
  } catch {
    return undefined;
  }
}

function selfContainedShowLocale(saved, { locales, rightToLeft, fallback, legacyNames }) {
  const root = document.documentElement;
  const locale = legacyNames[saved] ?? saved;
  root.lang = locales.includes(locale) ? locale : fallback;
  root.dir = rightToLeft.includes(locale) ? "rtl" : "ltr";
}

export const SHOW_SAVED_LOCALE_SCRIPT = `(${selfContainedShowLocale.toString()})((${selfContainedReadSavedLocale.toString()})(${JSON.stringify(SAVED_IN)}),${JSON.stringify(DOCUMENT_LOCALES)});`;

export function showLocale(locale) {
  selfContainedShowLocale(locale, DOCUMENT_LOCALES);
}

export function getPreferredLocale() {
  if (typeof window === "undefined") return DEFAULT_LOCALE;
  return normalizeLocale(selfContainedReadSavedLocale(SAVED_IN));
}

export async function savePreferredLocale(locale) {
  const response = await fetch("/api/locale", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ locale }),
  });
  if (!response.ok) throw new Error(`Locale update failed (${response.status})`);

  try {
    window.localStorage.setItem(LOCALE_STORAGE_KEY, locale);
  } catch {}
}
