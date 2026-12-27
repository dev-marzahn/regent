import { openAICompletionToClaudeMessage } from "../../translator/concerns/claudeMessage.js";
import { FORMATS } from "../../translator/formats.js";
import { openAICompletionToAntigravity } from "../../translator/response/openai-to-antigravity.js";
import { openAICompletionToResponses } from "./responsesReply.js";

const FROM_CHAT_REPLY = {
  [FORMATS.OPENAI_RESPONSES]: openAICompletionToResponses,
  [FORMATS.CLAUDE]: openAICompletionToClaudeMessage,
  [FORMATS.ANTIGRAVITY]: openAICompletionToAntigravity,
};

export function chatReplyForClient(chatReply, { sourceFormat, customToolNames }) {
  const convert = FROM_CHAT_REPLY[sourceFormat];
  return convert ? convert(chatReply, customToolNames) : chatReply;
}
