import { register } from "../index.js";
import { FORMATS } from "../formats.js";
import { textsAndInlineImages } from "../concerns/attachmentParts.js";
import { safeParseJSON } from "../concerns/json.js";
import { withAttachmentsBehindResults } from "../concerns/toolResultAttachments.js";
import { ROLE, OPENAI_BLOCK } from "../schema/index.js";
import { withFailureOf } from "../../rtk/failedToolResult.js";

/**
 * Convert OpenAI request to Ollama format
 *
 * Ollama expects:
 * - model: string
 * - messages: Array<{role: string, content: string, images?: string[] }>
 * - stream: boolean
 * - options?: {temperature?: number, num_predict?: number}
 *
 * Key differences from OpenAI:
 * - Content must be string, not array
 * - Multimodal images should be mapped to `message.images[]` (raw base64, no data: prefix)
 * - tool role maps to tool (Ollama supports tool messages)
 */
export function openaiToOllamaRequest(model, body, stream) {
  const result = {
    model: model,
    messages: normalizeMessages(body.messages),
    stream: stream
  };

  // Temperature
  if (body.temperature !== undefined) {
    result.options = result.options || {};
    result.options.temperature = body.temperature;
  }

  // Max tokens (Ollama uses num_predict)
  if (body.max_tokens !== undefined) {
    result.options = result.options || {};
    result.options.num_predict = body.max_tokens;
  }

  // Top_p
  if (body.top_p !== undefined) {
    result.options = result.options || {};
    result.options.top_p = body.top_p;
  }

  // Tools (Ollama supports tools in OpenAI format)
  if (body.tools && Array.isArray(body.tools)) {
    result.tools = body.tools;
  }

  // Tool choice
  if (body.tool_choice) {
    result.tool_choice = body.tool_choice;
  }

  return result;
}

/**
 * Normalize messages to Ollama format
 * - Content must be string
 * - tool messages: convert tool_call_id to tool_name
 * - assistant messages: keep tool_calls as-is
 */
function normalizeMessages(messages) {
  if (!Array.isArray(messages)) return messages;

  const result = [];
  const calledToolNames = new Map();

  for (const msg of withAttachmentsBehindResults(messages)) {
    // Handle tool result messages (OpenAI format -> Ollama format)
    if (msg.role === ROLE.TOOL) {
      const toolName = calledToolNames.get(msg.tool_call_id) || msg.name || "unknown_tool";

      result.push(withFailureOf(msg, {
        role: ROLE.TOOL,
        tool_name: toolName,
        content: textAndImagesIn(msg.content).text
      }));
      continue;
    }

    // Handle assistant messages with tool_calls
    if (msg.role === ROLE.ASSISTANT && msg.tool_calls) {
      const content = textAndImagesIn(msg.content).text;
      for (const { id, function: called } of msg.tool_calls) {
        if (id && called?.name) calledToolNames.set(id, called.name);
      }

      // Convert OpenAI tool_calls format to Ollama format
      const ollamaToolCalls = msg.tool_calls.map(tc => ({
        type: OPENAI_BLOCK.FUNCTION,
        function: {
          index: tc.index || 0,
          name: tc.function?.name || "",
          arguments: typeof tc.function?.arguments === "string" 
            ? safeParseJSON(tc.function.arguments || "{}", {})
            : tc.function?.arguments || {}
        }
      }));

      result.push({
        role: ROLE.ASSISTANT,
        content: content,
        tool_calls: ollamaToolCalls
      });
      continue;
    }

    // Normal messages
    const role = msg.role;
    const { text: content, images } = textAndImagesIn(msg.content);

    if (!content && images.length === 0 && role !== ROLE.ASSISTANT) continue;

    const out = {
      role: role,
      content: content
    };

    if (images.length > 0) {
      out.images = images;
    }

    result.push(out);
  }

  return result;
}

function textAndImagesIn(content) {
  if (!Array.isArray(content)) return { text: typeof content === "string" ? content : "", images: [] };
  const { texts, images } = textsAndInlineImages(content);
  return { text: texts.join("\n"), images: images.map(({ base64 }) => base64) };
}

// Register translator
register(FORMATS.OPENAI, FORMATS.OLLAMA, openaiToOllamaRequest, null);
