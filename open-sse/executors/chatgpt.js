import { BaseExecutor } from "./base.js";
import { PROVIDERS } from "../config/providers.js";
import { hasChatGptPlanScope } from "../config/chatgpt.js";
import { refreshProviderCredentials } from "../services/oauthCredentialManager.js";
import { errorResponse } from "../utils/error.js";
import { ROLE } from "../translator/schema/roles.js";

const OMIT_FIELDS = [
  "background", "conversation", "max_output_tokens", "max_tokens", "max_completion_tokens",
  "max_tool_calls", "metadata", "moderation", "multi_agent", "prompt",
  "prompt_cache_retention", "safety_identifier", "temperature", "top_logprobs",
  "top_p", "truncation", "user", "previous_response_id",
];
const HOSTED_TOOL_TYPES = new Set(["web_search", "web_search_preview"]);
const CLIENT_TOOL_TYPES = new Set(["function", "custom"]);

function isRecord(value) {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

class ChatGptRequestError extends Error {}

function checkTools(tools, depth = 0) {
  if (!Array.isArray(tools) || depth > 5) throw new ChatGptRequestError("Invalid ChatGPT tools.");
  for (const item of tools) {
    if (!isRecord(item)) throw new ChatGptRequestError("Invalid ChatGPT tools.");
    const type = String(item.type || "");
    if (type === "namespace") checkTools(item.tools, depth + 1);
    else if (!HOSTED_TOOL_TYPES.has(type) && !CLIENT_TOOL_TYPES.has(type)) {
      throw new ChatGptRequestError(`ChatGPT does not support tool type: ${type.slice(0, 60)}`);
    }
  }
}

export function prepareChatGptRequest(model, source) {
  const body = { ...(source || {}), model, store: false, stream: true };
  for (const key of Object.keys(body)) if (key.startsWith("_")) delete body[key];
  for (const key of OMIT_FIELDS) delete body[key];

  const input = typeof body.input === "string"
    ? [{ role: ROLE.USER, content: body.input }]
    : Array.isArray(body.input) ? body.input : [];
  body.input = input.map((value) => {
    if (!isRecord(value)) return value;
    const item = { ...value };
    if (item.type === "additional_tools") checkTools(item.tools);
    return item.role === ROLE.SYSTEM ? { ...item, role: ROLE.DEVELOPER } : item;
  });

  if (body.tools !== undefined) {
    checkTools(body.tools);
    const clientTools = body.tools.filter((tool) => isRecord(tool) && CLIENT_TOOL_TYPES.has(tool.type));
    body.tools = body.tools.filter((tool) => isRecord(tool) && !CLIENT_TOOL_TYPES.has(tool.type));
    if (clientTools.length) {
      body.input.unshift({ type: "additional_tools", role: ROLE.DEVELOPER, tools: clientTools });
    }
  }
  return body;
}

export class ChatGptExecutor extends BaseExecutor {
  constructor() {
    super("chatgpt", PROVIDERS.chatgpt);
  }

  buildUrl() {
    return `${PROVIDERS.chatgpt.baseUrl}`;
  }

  buildHeaders(credentials, stream = true) {
    return {
      "Content-Type": "application/json",
      Accept: "text/event-stream",
      Authorization: `Bearer ${credentials.accessToken || credentials.apiKey || ""}`,
      "User-Agent": "regent",
    };
  }

  transformRequest(model, body) {
    return prepareChatGptRequest(model, body);
  }

  refreshCredentials(credentials, log) {
    return refreshProviderCredentials("chatgpt", credentials, log);
  }

  async execute(input) {
    const scopeOk = hasChatGptPlanScope(input.credentials?.providerSpecificData?.scopes);
    if (!scopeOk) {
      return {
        response: errorResponse(
          403,
          "ChatGPT plan usage has not been authorized. Sign in again and allow plan usage."
        ),
      };
    }
    try {
      return await super.execute({ ...input, stream: true });
    } catch (error) {
      if (!(error instanceof ChatGptRequestError)) throw error;
      return {
        response: errorResponse(
          400,
          "This request contains unsupported ChatGPT input or tools. Check the ChatGPT preview limitations."
        ),
      };
    }
  }
}
