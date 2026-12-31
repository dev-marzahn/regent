import { OFFICE_TYPES_BY_EXTENSION } from "../config/officeFileTypes.js";

const TEXT_MODELS = [
  "gemini-4-hydrogen",
  "gemini-4-neon",
  "gemini-4-carbon",
  "gemini-4-argon",
  "gemini-helium",
  "gemini-3.8-flash",
  "gemini-3.7-flash",
  "gemini-3.6-flash",
  "gemini-3.5-flash",
  "gemini-3.5-flash-lite",
  "gemini-3.1-pro",
  "gemini-3.1-pro-preview",
  "gemini-3.1-pro-preview-customtools",
  "gemini-3.1-flash-lite",
  "gemini-3.1-flash-lite-preview",
  "gemini-3-pro-preview",
  "gemini-3-flash",
  "gemini-3-flash-preview",
  "gemini-2.5-pro",
  "gemini-2.5-flash",
  "gemini-2.5-flash-lite",
  "gemini-pro-latest",
  "gemini-flash-latest",
  "gemini-flash-lite-latest",
];
const IMAGE_MODELS = [
  "gemini-3.1-flash-image",
  "gemini-3.1-flash-lite-image",
  "gemini-nano-banana-2.1",
];
const VERTEX_ONLY_MODELS = [
  "gemini-2.5-flash-image",
  "gemini-3-pro-image",
  "gemini-nano-banana-3",
  "gemini-3.8-flash-cyber",
];
const OPENROUTER_ALIASES = ["gemini-neon-latest", "gemini-carbon-latest", "gemini-helium-latest"];
const VERCEL_VARIANTS = [
  "gemini-4-neon-fast",
  "gemini-3.6-flash-batch",
  "gemini-3.5-flash-lite-batch",
  "gemini-3.1-pro-preview-batch",
  "gemini-3.1-flash-lite-batch",
  "gemini-3-flash-batch",
  "gemini-2.5-flash-lite-batch",
];

const textModels = new Set(TEXT_MODELS);
const PDF_READERS = new Map([
  ["gemini", new Set([...TEXT_MODELS, ...IMAGE_MODELS, "gemini-decision-1", "gemini-decision-2"])],
  [
    "vertex",
    new Set([...TEXT_MODELS, ...IMAGE_MODELS, ...VERTEX_ONLY_MODELS, "gemini-decision-2"]),
  ],
  ["google-ai-plan", textModels],
  ["gemini-cli", textModels],
  ["antigravity", new Set([...TEXT_MODELS, "gemini-pro-agent"])],
  ["openrouter", new Set([...TEXT_MODELS, ...OPENROUTER_ALIASES])],
  ["vercel-ai-gateway", new Set([...TEXT_MODELS, ...VERCEL_VARIANTS])],
  ["bazaarlink", textModels],
  ["perplexity-agent", textModels],
]);

const OFFICE_MODEL = "gemini-4-hydrogen";
const OFFICE_PROVIDERS = new Set(["gemini", "vertex"]);

const LISTED_TYPES = [
  "application/pdf",
  "image/png",
  "image/jpeg",
  "image/webp",
  "image/heic",
  "image/heif",
  "image/bmp",
  "audio/wav",
  "audio/mp3",
  "audio/mpeg",
  "audio/aiff",
  "audio/aac",
  "audio/ogg",
  "audio/flac",
  "audio/m4a",
  "audio/l16",
  "audio/opus",
  "audio/alaw",
  "audio/mulaw",
  "audio/webm",
  "video/mp4",
  "video/mpeg",
  "video/mpg",
  "video/avi",
  "video/x-flv",
  "video/webm",
  "video/wmv",
  "video/3gpp",
  "video/mov",
  "video/quicktime",
];
const listedTypes = new Set(LISTED_TYPES);
const listedAndOfficeTypes = new Set([
  ...LISTED_TYPES,
  ...Object.values(OFFICE_TYPES_BY_EXTENSION),
]);

const VENDOR = /^.*\//;
const THINKING_SUFFIX = /\([^()]*\)$/;
const ROUTING_VARIANT = /:.*$/;
const TIER = /-(?:xhigh|high|medium|low|tiered)$/;

const documentedId = (model) =>
  [VENDOR, THINKING_SUFFIX, ROUTING_VARIANT, TIER].reduce(
    (id, extra) => id.replace(extra, ""),
    model.toLowerCase(),
  );

const readsPdf = (provider, model) => PDF_READERS.get(provider)?.has(documentedId(model)) === true;

export const documentedPdfInput = (provider, model) =>
  /gemini/i.test(model) ? { pdf: readsPdf(provider, model) } : {};

export function fileTypesGeminiReads(provider, model) {
  if (!readsPdf(provider, model)) return null;
  const readsOffice = OFFICE_PROVIDERS.has(provider) && documentedId(model) === OFFICE_MODEL;
  return readsOffice ? listedAndOfficeTypes : listedTypes;
}
