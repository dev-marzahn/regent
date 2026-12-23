import { FORMATS } from "../formats.js";
import { extractResponsesReasoningSummary } from "./reasoningSummaryParts.js";
import {
  CLAUDE_THINKING_DISPLAY,
  OPENAI_BLOCK,
  OPENAI_FINISH,
  RESPONSES_INCOMPLETE_REASON,
  RESPONSES_ITEM,
  RESPONSES_STATUS,
  ROLE,
} from "../schema/index.js";
import { formatClientUsage } from "../../utils/usageTracking.js";

function lastAssistantText(output) {
  for (let i = output.length - 1; i >= 0; i--) {
    const item = output[i];
    if (item?.type !== RESPONSES_ITEM.MESSAGE || !Array.isArray(item.content)) continue;
    let text = "";
    let fallback = "";
    for (const part of item.content) {
      if (part?.type === RESPONSES_ITEM.REFUSAL) {
        if (typeof part.refusal === "string") text += part.refusal;
      } else if (typeof part?.text === "string") {
        if (part.type === RESPONSES_ITEM.OUTPUT_TEXT) text += part.text;
        else fallback ||= part.text;
      }
    }
    if (text || fallback) return text || fallback;
  }
  return "";
}

function finishReason({ status, incomplete_details }, hasToolCalls) {
  if (!status || status === RESPONSES_STATUS.COMPLETED || status === RESPONSES_STATUS.DONE)
    return hasToolCalls ? OPENAI_FINISH.TOOL_CALLS : OPENAI_FINISH.STOP;
  return incomplete_details?.reason === RESPONSES_INCOMPLETE_REASON.CONTENT_FILTER
    ? OPENAI_FINISH.CONTENT_FILTER
    : OPENAI_FINISH.LENGTH;
}

const CLAUDE_TOOL_CALLS = [RESPONSES_ITEM.FUNCTION_CALL];
const CHAT_TOOL_CALLS = [RESPONSES_ITEM.FUNCTION_CALL, RESPONSES_ITEM.CUSTOM_TOOL_CALL];

function toolCallArguments(item) {
  const args = item.type === RESPONSES_ITEM.CUSTOM_TOOL_CALL ? item.input : item.arguments;
  return typeof args === "string" ? args : JSON.stringify(args || {});
}

export function responsesBodyToOpenAICompletion(
  responseBody,
  { sourceFormat, clientBody, fallbackModel },
) {
  const { output } = responseBody;
  const isForClaude = sourceFormat === FORMATS.CLAUDE;
  const toolCallTypes = isForClaude ? CLAUDE_TOOL_CALLS : CHAT_TOOL_CALLS;
  const toolCalls = output
    .filter((item) => toolCallTypes.includes(item?.type))
    .map((item, index) => ({
      id: item.call_id || `call_${item.name}_${Date.now()}_${index}`,
      type: OPENAI_BLOCK.FUNCTION,
      function: { name: item.name, arguments: toolCallArguments(item) },
    }));
  const hasToolCalls = toolCalls.length > 0;
  const message = {
    role: ROLE.ASSISTANT,
    content: lastAssistantText(output) || (hasToolCalls ? null : ""),
  };
  if (isForClaude && clientBody?.thinking?.display !== CLAUDE_THINKING_DISPLAY.OMITTED) {
    const summary = extractResponsesReasoningSummary(output);
    if (summary) message.reasoning_content = summary;
  }
  if (hasToolCalls) message.tool_calls = toolCalls;
  return {
    id: responseBody.id || `chatcmpl-${Date.now()}`,
    object: "chat.completion",
    created: responseBody.created_at || Math.floor(Date.now() / 1000),
    model: responseBody.model || fallbackModel,
    choices: [{ index: 0, message, finish_reason: finishReason(responseBody, hasToolCalls) }],
    usage: formatClientUsage(responseBody.usage || {}, FORMATS.OPENAI),
  };
}
