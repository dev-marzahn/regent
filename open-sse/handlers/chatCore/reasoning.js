import { FORMATS } from "../../translator/formats.js";
import { isGeminiEndpoint } from "./clientEndpoint.js";

const FORMATS_WITH_THINKING_BESIDE_THE_ANSWER = new Set([
  FORMATS.CLAUDE,
  FORMATS.ANTIGRAVITY,
  FORMATS.OPENAI_RESPONSES,
]);

const clientKeepsReasoning = ({ sourceFormat, endpoint }) =>
  FORMATS_WITH_THINKING_BESIDE_THE_ANSWER.has(sourceFormat) || isGeminiEndpoint(endpoint);

/** Drop reasoning_content from choices that also carry an answer, unless the client keeps it. */
export function stripAnsweredReasoning(choices, client) {
  if (!Array.isArray(choices) || clientKeepsReasoning(client)) return;
  for (const choice of choices) {
    if (choice?.message?.reasoning_content && choice.message.content) {
      delete choice.message.reasoning_content;
    }
  }
}
