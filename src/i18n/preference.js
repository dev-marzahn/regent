import { DEFAULT_LOCALE, LOCALE_COOKIE, isSupportedLocale, normalizeLocale } from "./config.js";

const LOCALE_STORAGE_KEY = "regent.locale";
const LEGACY_LOCALE_STORAGE_KEY = "9router.locale";

function readClientReadableLocaleCookie() {
  const prefix = `${LOCALE_COOKIE}=`;
  const cookie = document.cookie.split(";").map((part) => part.trim())
    .find((part) => part.startsWith(prefix));
  if (!cookie) return null;
  try {
    return normalizeLocale(decodeURIComponent(cookie.slice(prefix.length)));
  } catch {
    return DEFAULT_LOCALE;
  }
}

export function getPreferredLocale() {
  if (typeof window === "undefined") return DEFAULT_LOCALE;

  const cookieLocale = readClientReadableLocaleCookie();
  if (cookieLocale) return cookieLocale;

  try {
    const stored =
      window.localStorage.getItem(LOCALE_STORAGE_KEY) ??
      window.localStorage.getItem(LEGACY_LOCALE_STORAGE_KEY);
    if (isSupportedLocale(stored)) return stored;
  } catch {}

  return DEFAULT_LOCALE;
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
