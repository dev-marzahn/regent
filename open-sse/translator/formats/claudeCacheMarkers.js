import { ROLE } from "../schema/index.js";

export const MAX_MARKERS = 4;
const FIELDS_HOLDING_BLOCKS = ["content", "source"];

const unchanged = (block) => block;
const withoutMarker = ({ cache_control: _marker, ...unmarked }) => unmarked;

function copyBlocks(value, change) {
  if (Array.isArray(value)) return value.map((item) => copyBlocks(item, change));
  if (typeof value !== "object" || value === null) return value;
  const block = { ...value };
  for (const field of FIELDS_HOLDING_BLOCKS) {
    if (field in block) block[field] = copyBlocks(block[field], change);
  }
  return change(block);
}

export function withOwnMessages(body) {
  return body.messages ? { ...body, messages: copyBlocks(body.messages, unchanged) } : body;
}

export function removeClientCacheMarkers(body) {
  delete body.cache_control;
  for (const part of ["system", "tools", "messages"]) {
    if (part in body) body[part] = copyBlocks(body[part], withoutMarker);
  }
}

export function markedBlocks(value) {
  if (Array.isArray(value)) return value.flatMap(markedBlocks);
  if (typeof value !== "object" || value === null) return [];
  const nested = FIELDS_HOLDING_BLOCKS.flatMap((field) => markedBlocks(value[field]));
  return value.cache_control ? [...nested, value] : nested;
}

const isInstruction = (message) =>
  message?.role === ROLE.SYSTEM || message?.role === ROLE.DEVELOPER;

function withoutLeadingInstructions(messages) {
  const start = messages.findIndex((message) => !isInstruction(message));
  return start < 0 ? [] : messages.slice(start);
}

const isForOneHour = (marker) => marker?.ttl === "1h";

export function hasOneHourMarker(value) {
  return markedBlocks(value).some((block) => isForOneHour(block.cache_control));
}

export function asksForOneHourOnMessages(body) {
  if (isForOneHour(body?.cache_control)) return true;
  if (!Array.isArray(body?.messages)) return false;
  return hasOneHourMarker(withoutLeadingInstructions(body.messages));
}

export function countMarkersOutsideNestedBlocks({ system, tools, messages }) {
  const contents = Array.isArray(messages) ? messages.map((message) => message?.content) : [];
  return [system, tools, ...contents].flat().filter((block) => block?.cache_control).length;
}

export function trimMessageMarkers(body) {
  const room = MAX_MARKERS - markedBlocks([body.system, body.tools]).length;
  const marked = markedBlocks(body.messages);
  for (const block of marked.slice(0, Math.max(0, marked.length - room))) {
    delete block.cache_control;
  }
}
