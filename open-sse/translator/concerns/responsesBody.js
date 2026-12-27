import { FORMATS } from "../formats.js";
import { extractResponsesReasoningSummary } from "./reasoningSummaryParts.js";
import { OPENAI_BLOCK, RESPONSES_ITEM, ROLE } from "../schema/index.js";
import { responsesToOpenAIFinish } from "./finishReason.js";
import { formatClientUsage } from "../../utils/usageTracking.js";

function messageText({ content }) {
  let text = "";
  let fallback = "";
  for (const part of content) {
    if (part?.type === RESPONSES_ITEM.REFUSAL) {
      if (typeof part.refusal === "string") text += part.refusal;
    } else if (typeof part?.text === "string") {
      if (part.type === RESPONSES_ITEM.OUTPUT_TEXT) text += part.text;
      else fallback ||= part.text;
    }
  }
  return text || fallback;
}

const messageTexts = (output) =>
  output
    .filter((item) => item?.type === RESPONSES_ITEM.MESSAGE && Array.isArray(item.content))
    .map(messageText)
    .filter(Boolean);

const CLAUDE_TOOL_CALLS = [RESPONSES_ITEM.FUNCTION_CALL];
const CHAT_TOOL_CALLS = [RESPONSES_ITEM.FUNCTION_CALL, RESPONSES_ITEM.CUSTOM_TOOL_CALL];

function toolCallArguments(item) {
  const args = item.type === RESPONSES_ITEM.CUSTOM_TOOL_CALL ? item.input : item.arguments;
  return typeof args === "string" ? args : JSON.stringify(args || {});
}

export function responsesBodyToOpenAICompletion(
  responseBody,
  { sourceFormat, keepReasoning, keepEveryMessage, fallbackModel },
) {
  const { output } = responseBody;
  const toolCallTypes = sourceFormat === FORMATS.CLAUDE ? CLAUDE_TOOL_CALLS : CHAT_TOOL_CALLS;
  const toolCalls = output
    .filter((item) => toolCallTypes.includes(item?.type))
    .map((item, index) => ({
      id: item.call_id || `call_${item.name}_${Date.now()}_${index}`,
      type: OPENAI_BLOCK.FUNCTION,
      function: { name: item.name, arguments: toolCallArguments(item) },
    }));
  const hasToolCalls = toolCalls.length > 0;
  const texts = messageTexts(output);
  const text = keepEveryMessage ? texts.join("") : texts.at(-1);
  const message = { role: ROLE.ASSISTANT, content: text || (hasToolCalls ? null : "") };
  if (keepReasoning) {
    const summary = extractResponsesReasoningSummary(output);
    if (summary) message.reasoning_content = summary;
  }
  if (hasToolCalls) message.tool_calls = toolCalls;
  return {
    id: responseBody.id || `chatcmpl-${Date.now()}`,
    object: "chat.completion",
    created: responseBody.created_at || Math.floor(Date.now() / 1000),
    model: responseBody.model || fallbackModel,
    choices: [
      { index: 0, message, finish_reason: responsesToOpenAIFinish(responseBody, hasToolCalls) },
    ],
    usage: formatClientUsage(responseBody.usage || {}, FORMATS.OPENAI),
  };
}
