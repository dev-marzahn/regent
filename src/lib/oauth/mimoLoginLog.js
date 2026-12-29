import { excerptWithoutSecrets, failSafeRedactor } from "open-sse/utils/logWithoutSecrets.js";
import { REDACTED } from "open-sse/utils/maskSecrets.cjs";
import { secretsInCookie } from "./signInSecrets.js";

const DEEPEST_NESTED_VALUE = 4;
const MOST_ENCODING_LAYERS = 4;
const SHORT_SECRET = /^(?=.*\d).{4,7}$/;
const BINARY = /[\0\uFFFD]/;
const JSON_STRING = /"[^"\\]*(?:\\.[^"\\]*)*"/g;
const JSON_NUMBER = /-?\d[\d.eE+-]*/g;
const URL_BEFORE_ITS_QUERY = /(^|=)https?:\/\/[^?#&=]*(?=[?#])/gi;
const PART_CONTENT = /\r?\n\r?\n([\s\S]*?)(?:\r?\n)?$/;
const NAME_OF_FILLED_FIELD = /^([^=]+)=[^=]/;
const SPACES_AND_CONTROLS = /[\s\p{Cc}]+/gu;
const HTML_ENTITY = /&(?:#x0*([0-9a-f]{1,5})|#0*(\d{1,6})|(amp|lt|gt|quot|apos));/gi;
const CHARACTER_OF_NAMED_ENTITY = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" };

function valuesInJson(text) {
  const strings = [];
  JSON.parse(text, (_name, value) => {
    if (typeof value === "string") strings.push(value);
    return value;
  });
  const numbers = text.replace(JSON_STRING, "").match(JSON_NUMBER) ?? [];
  return [...strings, ...numbers];
}

const valuesInQuery = (query) =>
  query
    .replace(URL_BEFORE_ITS_QUERY, "$1")
    .split(/[?&#]/)
    .flatMap((field) => {
      if (!field.includes("=")) return field ? [field] : [];
      const [[, value] = []] = new URLSearchParams(field);
      return value ? [field.slice(field.indexOf("=") + 1), value] : [];
    });

function valuesInText(text) {
  try {
    return valuesInJson(text);
  } catch (error) {
    if (error.name !== "SyntaxError") throw error;
    return valuesInQuery(text);
  }
}

const withNestedValues = (values, levels = DEEPEST_NESTED_VALUE) =>
  levels
    ? values.flatMap((value) => [value, ...withNestedValues(valuesInText(value), levels - 1)])
    : [];

function valuesInMultipart(text, contentType) {
  const [, boundary] = contentType.match(/boundary="?([^";]+)/i);
  const [, ...parts] = text.split(`--${boundary}`);
  if (!parts.pop()?.startsWith("--")) throw new Error("The form is cut off");
  return parts.map((part) => part.match(PART_CONTENT)[1]);
}

function valuesInForm({ text, contentType }) {
  if (!text) return [];
  if (BINARY.test(text)) throw new Error("The form is not text");
  if (/multipart/i.test(contentType)) return valuesInMultipart(text, contentType);
  return /urlencoded/i.test(contentType) ? valuesInText(text) : valuesInJson(text);
}

const valuesInAddress = (address) => valuesInQuery(address.replace(/^[^?#]*/, ""));

const withoutOneEncodingLayer = (text) =>
  text
    .replace(/\\+u([0-9a-f]{4})/gi, (_escape, hex) => String.fromCharCode(parseInt(hex, 16)))
    .replace(/\\+(["/])/g, "$1")
    .replaceAll("\\\\", "\\")
    .replace(HTML_ENTITY, (_entity, hex, decimal, name) =>
      name
        ? CHARACTER_OF_NAMED_ENTITY[name.toLowerCase()]
        : String.fromCodePoint(hex ? parseInt(hex, 16) : Number(decimal)),
    )
    .replace(/(?:%[0-9a-f]{2})+/gi, (bytes) =>
      Buffer.from(bytes.replaceAll("%", ""), "hex").toString("utf8"),
    );

function decoded(text) {
  let rest = text;
  for (let layer = 0; layer < MOST_ENCODING_LAYERS; layer++) rest = withoutOneEncodingLayer(rest);
  return rest;
}

const escapeRegExp = (value) => value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

const withoutShortSecrets = (text, secrets) =>
  secrets
    .filter((secret) => SHORT_SECRET.test(secret))
    .reduce(
      (rest, secret) =>
        rest.replace(new RegExp(`(?<!\\d)${escapeRegExp(secret)}(?!\\d)`, "g"), REDACTED),
      text,
    );

export function refusalWithoutSecrets(body, { addresses, cookies, browserCookies, form }) {
  try {
    const exchanged = [
      ...addresses.flatMap(valuesInAddress),
      ...cookies,
      ...secretsInCookie(browserCookies),
      ...valuesInForm(form),
    ];
    const secrets = [...new Set(withNestedValues(exchanged).map(decoded))];
    const redacted = withoutShortSecrets(failSafeRedactor(secrets)(decoded(body)), secrets);
    return excerptWithoutSecrets(redacted.replace(SPACES_AND_CONTROLS, " "));
  } catch {
    return REDACTED;
  }
}

export function addressWithoutValues(address) {
  const [path, query = ""] = address.split(/[?#]/);
  const names = query.split("&").flatMap((field) => field.match(NAME_OF_FILLED_FIELD)?.[1] ?? []);
  return names.length ? `${path}?${names.join("&")}` : path;
}
