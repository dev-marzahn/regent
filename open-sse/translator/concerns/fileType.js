import { OFFICE_TYPES_BY_EXTENSION } from "../../config/officeFileTypes.js";
import { fileTextPart } from "./file.js";
import { nonempty } from "./geminiValues.js";
import { detectImageMime, isWebAddress, parseDataUri } from "./image.js";

const PDF = "application/pdf";
const PLAIN_TEXT = "text/plain";
const ZIP = "application/zip";
const UNKNOWN = "application/octet-stream";

const TYPES_BY_EXTENSION = new Map(
  Object.entries({
    ...OFFICE_TYPES_BY_EXTENSION,
    pdf: PDF,
    txt: PLAIN_TEXT,
    md: "text/markdown",
    csv: "text/csv",
    html: "text/html",
    json: "application/json",
    xml: "application/xml",
    yaml: "application/yaml",
    yml: "application/yaml",
    png: "image/png",
    jpg: "image/jpeg",
    jpeg: "image/jpeg",
    webp: "image/webp",
    heic: "image/heic",
    heif: "image/heif",
    bmp: "image/bmp",
    mp3: "audio/mpeg",
    wav: "audio/wav",
    ogg: "audio/ogg",
    flac: "audio/flac",
    aac: "audio/aac",
    m4a: "audio/m4a",
    mp4: "video/mp4",
    mpeg: "video/mpeg",
    mov: "video/quicktime",
    webm: "video/webm",
  }),
);
const officeTypes = new Set(Object.values(OFFICE_TYPES_BY_EXTENSION));

const DATA_URI_WITHOUT_TYPE = /^data:(?:;[^;,]+)*;base64,/i;
const PDF_SIGNATURE = "%PDF";
const OFFICE_CONTAINER_SIGNATURES = ["PK\x03\x04", "\xD0\xCF\x11\xE0"];
const SIGNATURE_CHARACTERS = 64;

function typeByExtension(name) {
  if (!nonempty(name)) return null;
  const extension = /\.(\w*[a-z]\w*)$/i.exec(name.trim())?.[1];
  return extension ? (TYPES_BY_EXTENSION.get(extension.toLowerCase()) ?? UNKNOWN) : null;
}

const pathOf = (address) =>
  nonempty(address) ? address.replace(/^\w+:\/\/[^/?#]*/, "").replace(/[?#].*$/s, "") : null;

const isCleanText = (base64) => fileTextPart({ file: { file_data: base64 } }) !== null;

function typeByContent(base64, namedType) {
  const head = Buffer.from(base64.slice(0, SIGNATURE_CHARACTERS), "base64");
  const signature = head.toString("latin1");
  if (signature.startsWith(PDF_SIGNATURE)) return PDF;
  if (OFFICE_CONTAINER_SIGNATURES.some((start) => signature.startsWith(start))) {
    return officeTypes.has(namedType) ? namedType : ZIP;
  }
  if (isCleanText(base64)) return PLAIN_TEXT;
  return detectImageMime(head) ?? namedType ?? UNKNOWN;
}

export function attachedFile(part) {
  if (part.source) {
    const { media_type, data, url } = part.source;
    return { name: part.title, declaredType: media_type, base64: data, address: url };
  }
  const { filename: name, file_data, file_url } = part.file ?? part;
  const inline = parseDataUri(file_data);
  if (inline) return { name, declaredType: inline.mimeType, base64: inline.base64 };
  if (!nonempty(file_data)) return { name, address: file_url };
  const base64 = file_data.replace(DATA_URI_WITHOUT_TYPE, "");
  return base64.includes(":") ? { name, address: file_data } : { name, base64, address: file_url };
}

export function fileTypeOf({ name, declaredType, base64, address }) {
  const declared = nonempty(declaredType) ? declaredType.toLowerCase() : UNKNOWN;
  if (declared !== UNKNOWN) return declared;
  const namedType = typeByExtension(name) ?? typeByExtension(pathOf(address));
  if (nonempty(base64)) return typeByContent(base64, namedType);
  return namedType ?? (isWebAddress(address) ? PDF : UNKNOWN);
}
