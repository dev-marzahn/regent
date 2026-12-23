import { imagesMarkdown } from "../../translator/concerns/imageMarkdown.js";
import { FORMATS } from "../../translator/formats.js";
import {
  OPENAI_FINISH,
  RESPONSES_INCOMPLETE_REASON,
  RESPONSES_ITEM,
  RESPONSES_STATUS,
  ROLE,
} from "../../translator/schema/index.js";
import { customToolInput } from "../../utils/customTools.js";
import { formatClientUsage } from "../../utils/usageTracking.js";

const INCOMPLETE_REASON_BY_FINISH = {
  [OPENAI_FINISH.LENGTH]: RESPONSES_INCOMPLETE_REASON.MAX_OUTPUT_TOKENS,
  [OPENAI_FINISH.CONTENT_FILTER]: RESPONSES_INCOMPLETE_REASON.CONTENT_FILTER,
};

function toolCallItem(toolCall, customToolNames) {
  const id = toolCall.id || "";
  const fn = toolCall.function || {};
  const call = { call_id: id, name: fn.name || "" };
  if (customToolNames?.has(fn.name)) {
    return {
      type: RESPONSES_ITEM.CUSTOM_TOOL_CALL,
      id: `ctc_${id}`,
      ...call,
      input: customToolInput(fn.arguments),
    };
  }
  return {
    type: RESPONSES_ITEM.FUNCTION_CALL,
    id: `fc_${id}`,
    ...call,
    arguments: typeof fn.arguments === "string" ? fn.arguments : JSON.stringify(fn.arguments || {}),
  };
}

const outputText = (text) => ({ type: RESPONSES_ITEM.OUTPUT_TEXT, text, annotations: [] });
const refusalPart = (refusal) => ({ type: RESPONSES_ITEM.REFUSAL, refusal });

function messageParts({ content, refusal, images }) {
  return [
    [content, outputText],
    [refusal, refusalPart],
    [imagesMarkdown(images), outputText],
  ].flatMap(([text, toPart]) => (typeof text === "string" && text ? [toPart(text)] : []));
}

function outputItems(message, customToolNames) {
  const output = [];
  const reasoning = message.reasoning_content || message.reasoning;
  if (typeof reasoning === "string" && reasoning) {
    output.push({
      type: RESPONSES_ITEM.REASONING,
      summary: [{ type: RESPONSES_ITEM.SUMMARY_TEXT, text: reasoning }],
    });
  }
  const content = messageParts(message);
  if (content.length > 0) {
    output.push({ type: RESPONSES_ITEM.MESSAGE, role: ROLE.ASSISTANT, content });
  }
  for (const call of message.tool_calls || []) output.push(toolCallItem(call, customToolNames));
  return output;
}

export function openAICompletionToResponses(completion, customToolNames) {
  const choice = completion?.choices?.[0];
  if (!choice) return completion;
  const incompleteReason = INCOMPLETE_REASON_BY_FINISH[choice.finish_reason];

  return {
    id: `resp_${completion.id || ""}`.replace(/^resp_chatcmpl-/, "resp_"),
    object: "response",
    created_at: completion.created || Math.floor(Date.now() / 1000),
    model: completion.model || "unknown",
    status: incompleteReason ? RESPONSES_STATUS.INCOMPLETE : RESPONSES_STATUS.COMPLETED,
    ...(incompleteReason && { incomplete_details: { reason: incompleteReason } }),
    background: false,
    error: null,
    output: outputItems(choice.message || {}, customToolNames),
    usage: formatClientUsage(completion.usage || {}, FORMATS.OPENAI_RESPONSES),
  };
}
