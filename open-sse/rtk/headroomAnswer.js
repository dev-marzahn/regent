import { CLAUDE_BLOCK, OPENAI_BLOCK, ROLE } from "../translator/schema/index.js";

export function whyAnswerIsRefused(sentMessages, returnedMessages) {
  if (returnedMessages.length === 0) return "proxy response has no messages";
  if (!returnedMessages.every(isUsableMessage)) {
    return "proxy response has an entry that is not a usable message";
  }
  if (!keepsCallsWithTheirResults(sentMessages, returnedMessages)) {
    return "proxy response did not keep tool calls with their results";
  }
  return null;
}

function isUsableMessage(message) {
  return (
    isObject(message) &&
    itemsOf(message.content).every(isObject) &&
    itemsOf(message.tool_calls).every(isUsableCall)
  );
}

function isUsableCall(call) {
  return isObject(call) && (call.type !== OPENAI_BLOCK.FUNCTION || isObject(call.function));
}

function keepsCallsWithTheirResults(sentMessages, returnedMessages) {
  const answeredWhenSent = new Set(sentMessages.flatMap(resultIdsIn));
  const unpairedWhenSent = new Set(unpairedIds(sentMessages));
  return (
    returnedMessages.flatMap(resultIdsIn).every((id) => answeredWhenSent.has(id)) &&
    unpairedIds(returnedMessages).every((id) => unpairedWhenSent.has(id))
  );
}

function unpairedIds(messages) {
  const unpaired = [];
  let openCalls = new Set();
  for (const message of messages) {
    for (const id of resultIdsIn(message)) {
      if (openCalls.has(id)) openCalls.delete(id);
      else unpaired.push(id);
    }
    if (message.role === ROLE.TOOL) continue;
    unpaired.push(...openCalls);
    openCalls = new Set(callIdsIn(message));
  }
  return [...unpaired, ...openCalls];
}

function callIdsIn(message) {
  const blocks = itemsOf(message.content).filter(({ type }) => type === CLAUDE_BLOCK.TOOL_USE);
  return [...itemsOf(message.tool_calls), ...blocks].map(({ id }) => id);
}

function resultIdsIn(message) {
  if (message.role === ROLE.TOOL) return [message.tool_call_id];
  return itemsOf(message.content)
    .filter(({ type }) => type === CLAUDE_BLOCK.TOOL_RESULT)
    .map(({ tool_use_id }) => tool_use_id);
}

function itemsOf(value) {
  return Array.isArray(value) ? value : [];
}

function isObject(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}
