// Claude helper functions for translator
import { DEFAULT_THINKING_CLAUDE_SIGNATURE } from "../../config/defaultThinkingSignature.js";
import { ROLE, CLAUDE_BLOCK } from "../schema/index.js";
import { adjustMaxTokens } from "./maxTokens.js";
import { markedBlocks, removeClientCacheMarkers, trimMessageMarkers } from "./claudeCacheMarkers.js";
import { isClaudeModel } from "../concerns/claudeModel.js";
import { isToolAnthropicDefines } from "../concerns/toolCall.js";
import { applyCloaking } from "../../utils/claudeCodeRequest.js";
import { resolveSessionId } from "../../utils/sessionManager.js";
import { isValidClaudeSignature, thinkingSignature, warnOfUnknownSignature } from "../../utils/claudeSignature.js";
import { completeClaudeThinking, isKnownClaudeSignature } from "../../services/claudeThinkingStore.js";
import { PROVIDERS } from "../../providers/index.js";
import { getCapabilitiesForModel } from "../../providers/capabilities.js";
import { isDeepSeekModel } from "../../providers/models/helpers.js";
import { DEFAULT_MAX_TOKENS } from "../../config/runtimeConfig.js";

const CACHE_CONTROL_5M = { type: "ephemeral" };
const CACHE_CONTROL_1H = { type: "ephemeral", ttl: "1h" };

// Anthropic rejects a tool carrying BOTH defer_loading:true and cache_control
// ("Tools defer_loading cannot use prompt caching", #3567). MCP clients put
// deferred tools at the tail, which is exactly where the cache anchor lands.
// Anchor on the last tool that CAN be cached instead of dropping caching.
export function lastCacheableToolIndex(tools) {
  if (!Array.isArray(tools)) return -1;
  for (let i = tools.length - 1; i >= 0; i--) {
    if (tools[i]?.defer_loading !== true) return i;
  }
  return -1;
}

// Check if message has valid non-empty content
// A block type outside this list makes the whole message count as empty and be
// dropped by prepareClaudeRequest — so anything the caller can legitimately
// send alone must be listed. container_upload (Files API) is one of those:
// a user turn whose only block is a file reference is valid Anthropic input
// (#4316), and dropping it forwarded `messages: []` to the provider.
const CONTENTFUL_BLOCKS = new Set([
  CLAUDE_BLOCK.TOOL_USE,
  CLAUDE_BLOCK.TOOL_RESULT,
  CLAUDE_BLOCK.IMAGE,
  CLAUDE_BLOCK.DOCUMENT,
  CLAUDE_BLOCK.CONTAINER_UPLOAD,
]);

function isContentfulBlock(block) {
  if (!block) return false;
  if (block.type === CLAUDE_BLOCK.TEXT) return !!block.text?.trim();
  return CONTENTFUL_BLOCKS.has(block.type);
}

export function hasValidContent(msg) {
  if (typeof msg.content === "string" && msg.content.trim()) return true;
  if (msg.content && typeof msg.content === "object" && !Array.isArray(msg.content)) {
    return isContentfulBlock(msg.content);
  }
  if (Array.isArray(msg.content)) {
    return msg.content.some(isContentfulBlock);
  }
  return false;
}

const SERVER_TOOL_RESULT_TYPE = /^(?!mcp_).+_tool_result$/;

const isServerToolResult = (block) => SERVER_TOOL_RESULT_TYPE.test(block?.type);

const isServerToolBlock = (block) => block?.type === CLAUDE_BLOCK.SERVER_TOOL_USE || isServerToolResult(block);

const hasServerToolBlock = ({ content }) => Array.isArray(content) && content.some(isServerToolBlock);

// Content may arrive as a single content block object (spec allows string | array;
// some clients send the bare object). Wrap it as a one-block array and strip any
// client-placed cache_control: a bare-object marker must never survive
// normalization, on any path, guard or no guard.
function normalizeMessageContent(msg) {
  const c = msg?.content;
  if (c && typeof c === "object" && !Array.isArray(c)) {
    delete c.cache_control;
    msg.content = [c];
  }
  return msg;
}

const BLOCKS_ALLOWED_AFTER_TOOL_USE = new Set([
  CLAUDE_BLOCK.TOOL_USE,
  CLAUDE_BLOCK.THINKING,
  CLAUDE_BLOCK.REDACTED_THINKING,
]);

// Fix tool_use/tool_result ordering for Claude API
// 1. Assistant message with tool_use: remove text AFTER tool_use (Claude doesn't allow)
// 2. Merge consecutive same-role messages
export function fixToolUseOrdering(messages, { keepServerToolBlocks = false } = {}) {
  if (messages.length <= 1) return messages;

  const mayFollowToolUse = (block) => BLOCKS_ALLOWED_AFTER_TOOL_USE.has(block.type)
    || (keepServerToolBlocks && isServerToolBlock(block));

  // Pass 1: Fix assistant messages with tool_use - remove text after tool_use
  for (const msg of messages) {
    if (msg.role === ROLE.ASSISTANT && Array.isArray(msg.content)) {
      const firstToolUse = msg.content.findIndex(b => b.type === CLAUDE_BLOCK.TOOL_USE);
      if (firstToolUse !== -1) {
        msg.content = msg.content.filter((block, i) => i < firstToolUse || mayFollowToolUse(block));
      }
    }
  }

  // Pass 2: Merge consecutive same-role messages
  const merged = [];

  for (const msg of messages) {
    const last = merged[merged.length - 1];

    if (last && last.role === msg.role) {
      // Merge content arrays
      const lastContent = Array.isArray(last.content) ? last.content : [{ type: CLAUDE_BLOCK.TEXT, text: last.content }];
      const msgContent = Array.isArray(msg.content) ? msg.content : [{ type: CLAUDE_BLOCK.TEXT, text: msg.content }];

      // Put tool_result first, then other content
      const toolResults = [...lastContent.filter(b => b.type === CLAUDE_BLOCK.TOOL_RESULT), ...msgContent.filter(b => b.type === CLAUDE_BLOCK.TOOL_RESULT)];
      const otherContent = [...lastContent.filter(b => b.type !== CLAUDE_BLOCK.TOOL_RESULT), ...msgContent.filter(b => b.type !== CLAUDE_BLOCK.TOOL_RESULT)];

      last.content = [...toolResults, ...otherContent];
    } else {
      // Ensure content is array
      const content = Array.isArray(msg.content) ? msg.content : [{ type: CLAUDE_BLOCK.TEXT, text: msg.content }];
      merged.push({ role: msg.role, content: [...content] });
    }
  }

  return merged;
}

function acceptsOnlyClaudeSignatures(provider, model) {
  if (provider === "claude") return true;
  return PROVIDERS[provider]?.quirks?.claudeModelsNeedClaudeSignatures === true && isClaudeModel(model);
}

const SIGNATURE_WARN_PREFIX_LEN = 4;

function isKeepableClaudeSignature(signature, provider, model) {
  if (isKnownClaudeSignature({ signature, provider, model })) return true;
  if (isValidClaudeSignature(signature)) return true;
  const prefix = typeof signature === "string" ? signature.trim().slice(0, SIGNATURE_WARN_PREFIX_LEN) : "";
  warnOfUnknownSignature(prefix, provider, model);
  return false;
}

function restoreSignedThinking(msg, body, scope) {
  const type = body.thinking?.type;
  if (type !== "enabled" && type !== "adaptive") return [];
  const { content, restored } = completeClaudeThinking({ content: msg.content, ...scope, model: body.model });
  msg.content = content;
  return restored;
}

function redactedThinkingTurn(msg, provider, model) {
  if (msg.role !== ROLE.ASSISTANT || !Array.isArray(msg.content)) return null;
  const isKept = msg.content.some((b) => b.type === CLAUDE_BLOCK.REDACTED_THINKING && isKeepableClaudeSignature(b.data, provider, model));
  if (!isKept) return null;
  return { ...msg, content: msg.content.filter((b) => b.type === CLAUDE_BLOCK.THINKING || b.type === CLAUDE_BLOCK.REDACTED_THINKING) };
}

function buildThinkingPlaceholder(provider, unsigned = false) {
  const block = {
    type: CLAUDE_BLOCK.THINKING,
    thinking: ".",
  };

  // DeepSeek's Anthropic-compatible endpoint requires a thinking block in
  // thinking mode, but it does not need Anthropic's signed-thinking fallback.
  // The same applies to DeepSeek models served through other providers'
  // Claude transports (opencode-go /messages).
  if (provider !== "deepseek" && !unsigned) {
    block.signature = DEFAULT_THINKING_CLAUDE_SIGNATURE;
  }

  return block;
}

// Anthropic validates server_tool_use ids against this pattern and rejects the
// whole request with a 400 when one does not match. A combo that falls back to a
// provider with its own built-in tools (z.ai/glm emits OpenAI-style `call_` ids for
// its analyze_image tool) leaves such blocks in the history, so every later Claude
// turn carries a poisoned id.
const CLAUDE_SERVER_TOOL_USE_ID = /^srvtoolu_[a-zA-Z0-9_]+$/;

function isAnthropicServerToolId(id) {
  return CLAUDE_SERVER_TOOL_USE_ID.test(String(id ?? ""));
}

function hasForeignServerToolUseId(block) {
  return block?.type === CLAUDE_BLOCK.SERVER_TOOL_USE && !isAnthropicServerToolId(block.id);
}

function withoutForeignServerTools(messages) {
  const blocks = messages.flatMap(({ content }) => (Array.isArray(content) ? content : []));
  const foreignCallIds = new Set(blocks.filter(hasForeignServerToolUseId).map(({ id }) => id));
  const isForeignResult = (block) => isServerToolResult(block)
    ? !isAnthropicServerToolId(block.tool_use_id)
    : block?.type === CLAUDE_BLOCK.TOOL_RESULT && foreignCallIds.has(block.tool_use_id);
  const isAccepted = (block) => !hasForeignServerToolUseId(block) && !isForeignResult(block);

  return messages.map((msg) => Array.isArray(msg.content)
    ? { ...msg, content: msg.content.filter(isAccepted) }
    : msg);
}

// Newer Claude models reject a body that ends on an assistant turn ("does not
// support assistant message prefill"). Cleanup passes delete messages left empty,
// so a trailing user turn that was empty (or held only dropped blocks) silently
// turns the previous assistant turn into the last one. Restore a user turn only
// when the client did not itself end on assistant (real prefill is its choice).
const TRAILING_USER_PLACEHOLDER = "Continue.";

export function ensureTrailingUserTurn(messages, originalLastRole) {
  if (!Array.isArray(messages) || originalLastRole === ROLE.ASSISTANT) return messages;
  if (messages[messages.length - 1]?.role !== ROLE.ASSISTANT) return messages;
  return [...messages, { role: ROLE.USER, content: [{ type: CLAUDE_BLOCK.TEXT, text: TRAILING_USER_PLACEHOLDER }] }];
}

// thinking/redacted_thinking blocks do not accept cache_control.
function markLastCacheableBlock(msg) {
  if (!Array.isArray(msg?.content)) return;
  for (let i = msg.content.length - 1; i >= 0; i--) {
    const block = msg.content[i];
    if (typeof block !== "object" || block === null) continue;
    if (block.type === CLAUDE_BLOCK.THINKING || block.type === CLAUDE_BLOCK.REDACTED_THINKING) continue;
    block.cache_control = { ...CACHE_CONTROL_5M };
    return;
  }
}

function markFinalToolResults(body) {
  const messages = body?.messages;
  const last = Array.isArray(messages) ? messages[messages.length - 1] : null;
  if (last?.role !== ROLE.USER || !Array.isArray(last.content)) return;
  if (!last.content.some((block) => block?.type === CLAUDE_BLOCK.TOOL_RESULT)) return;
  if (last.content.some((block) => block?.cache_control)) return;
  markLastCacheableBlock(last);
}

function putStringContentInTextBlock(msg) {
  if (typeof msg?.content === "string") msg.content = [{ type: CLAUDE_BLOCK.TEXT, text: msg.content }];
}

function markLastMessage(body) {
  const last = body.messages?.at?.(-1);
  putStringContentInTextBlock(last);
  if (!Array.isArray(last?.content)) return;
  const nonEmpty = last.content.filter((block) => block?.type !== CLAUDE_BLOCK.TEXT || block.text?.trim());
  markLastCacheableBlock({ content: nonEmpty });
}

function markTail(body, asksForAutomaticCaching) {
  if (asksForAutomaticCaching) markLastMessage(body);
  else markFinalToolResults(body);
}

export function applyCacheLifetime(body, asksForOneHour) {
  if (!asksForOneHour) return;
  if (markedBlocks(body.messages).length === 0) markLastMessage(body);
  for (const block of markedBlocks(body.messages)) block.cache_control = { ...CACHE_CONTROL_1H };
}

// Prepare request for Claude format endpoints
// - Cleanup cache_control
// - Filter empty messages
// - Add thinking block for Anthropic endpoint (provider === "claude")
// - Fix tool_use/tool_result ordering
// - Apply cloaking (billing header + fake user ID) for OAuth tokens
export function hoistToolResultImages(body) {
  if (!Array.isArray(body?.messages)) return body;
  let touched = false;
  const messages = body.messages.map((msg) => {
    if (msg?.role !== ROLE.USER || !Array.isArray(msg.content)) return msg;
    const hoisted = [];
    const content = msg.content.map((block) => {
      if (block?.type !== CLAUDE_BLOCK.TOOL_RESULT || !Array.isArray(block.content)) return block;
      const images = block.content.filter((c) => c?.type === CLAUDE_BLOCK.IMAGE);
      if (!images.length) return block;
      const rest = block.content.filter((c) => c?.type !== CLAUDE_BLOCK.IMAGE);
      hoisted.push({ type: CLAUDE_BLOCK.TEXT, text: `[Image from tool result ${block.tool_use_id}]` }, ...images);
      return { ...block, content: rest.length ? rest : [{ type: CLAUDE_BLOCK.TEXT, text: "(image attached below)" }] };
    });
    if (!hoisted.length) return msg;
    touched = true;
    // tool_result blocks must lead a user message; the hoisted image follows them.
    return { ...msg, content: [...content, ...hoisted] };
  });
  return touched ? { ...body, messages } : body;
}

const hasClaudeToolName = ({ name }) => typeof name === "string";

const isClaudeCustomTool = (tool) => tool.type === "custom" && hasClaudeToolName(tool);

const isClientTool = (tool) => !tool.type || tool.type === "function" || isClaudeCustomTool(tool);

const acceptsAnthropicTools = (provider) => PROVIDERS[provider]?.quirks?.acceptsAnthropicTools === true;

function acceptsBuiltInTool(provider, tool) {
  if (PROVIDERS[provider]?.quirks?.claudeSupportedToolTypes?.includes(tool.type)) return true;
  return acceptsAnthropicTools(provider) && isToolAnthropicDefines(tool) && hasClaudeToolName(tool);
}

function toUntypedClaudeTool({ type: _type, ...tool }) {
  if (!tool.function) return tool;
  const { name, description, parameters } = tool.function;
  return { name, description, input_schema: parameters };
}

const isClaudeNoneChoice = (choice) => choice?.type === "none";

const forcesToolIn = (tools, choice) => choice?.type === "tool" && tools.some(({ name }) => name === choice.name);

export function withoutNoneWhenNoTools(body) {
  if (body.tools?.length > 0 || !isClaudeNoneChoice(body.tool_choice)) return body;
  const { tool_choice: _none, ...rest } = body;
  return rest;
}

export function prepareClaudeRequest(body, provider = null, apiKey = null, connectionId = null, rawHeaders = null, sessionId = null, apiKeyId = null) {
  const asksForAutomaticCaching = Boolean(body.cache_control);
  if (asksForAutomaticCaching) {
    body = { ...body };
    removeClientCacheMarkers(body);
  }
  const restoredThinking = [];
  const outputConfigModels = PROVIDERS[provider]?.quirks?.outputConfigModels;
  if (outputConfigModels && !outputConfigModels.includes(body.model)) {
    delete body.output_config;
  }

  // Claude Code puts a `context_management` block (context-editing strategy) in
  // every request; only Anthropic accepts it — gateways fronting other engines
  // answer 400 "context_management: Extra inputs are not permitted". Same-format
  // claude→claude requests skip body rebuilding in the translator, so the field
  // rides through to every non-Anthropic provider on the Claude transport.
  const isAnthropicServing = provider === "claude" || provider?.startsWith?.("anthropic-compatible-");
  if (!isAnthropicServing) {
    delete body.context_management;
  }

  // Models whose API rejects thinking "disabled" and forced tool use with a 400
  // (Sonnet 5.5). Runs on every Claude-bound body, so OpenAI clients, native
  // passthrough and the provider-level "off" override are all covered.
  const modelCaps = getCapabilitiesForModel(provider, body.model);
  if (modelCaps.thinkingOffType && body.thinking?.type === "disabled") {
    body.thinking = { type: modelCaps.thinkingOffType };
    // between_tools only accepts effort up to high.
    const effort = body.output_config?.effort;
    if (effort === "xhigh" || effort === "max") body.output_config = { ...body.output_config, effort: "high" };
  }
  if (modelCaps.forcedToolChoice === false && (body.tool_choice?.type === "any" || body.tool_choice?.type === "tool")) {
    const { disable_parallel_tool_use } = body.tool_choice;
    body.tool_choice = { type: "auto", ...(disable_parallel_tool_use !== undefined ? { disable_parallel_tool_use } : {}) };
  }

  // Clamp max_tokens to the model's real output ceiling. Models whose caps
  // declare a higher maxOutput (e.g. Opus 4.8 / Sonnet 4.6 = 128000) are allowed
  // up to it, so max-effort thinking gets full budget; others fall back to the
  // conservative 64000 default.
  if (body.max_tokens) {
    const ceiling = modelCaps.maxOutput || DEFAULT_MAX_TOKENS;
    if (body.max_tokens > ceiling) body.max_tokens = ceiling;

    // Reconcile against thinking budget. applyThinking (thinkingUnified.js) runs
    // AFTER adjustMaxTokens capped max_tokens, and the claude-budget format maps
    // max effort → budget_tokens 128000 — larger than the clamped max_tokens.
    // Anthropic requires max_tokens strictly greater than budget_tokens (else 400).
    // Prefer raising max_tokens to preserve the requested thinking depth; if the
    // budget alone meets/exceeds the ceiling, cap output and shrink the budget so
    // some tokens remain for the answer.
    if (body.thinking?.type === "enabled" && body.thinking.budget_tokens && body.thinking.budget_tokens >= body.max_tokens) {
      body.max_tokens = Math.min(body.thinking.budget_tokens + 1024, ceiling);
      if (body.thinking.budget_tokens >= body.max_tokens) {
        body.thinking.budget_tokens = Math.max(1024, body.max_tokens - 1024);
      }
    }
  }

  // 1. System: remove all cache_control, add only to last block with ttl 1h.
  // A string system has nowhere to carry the marker, so it becomes one text block
  // first; otherwise the system prompt is never cached.
  if (typeof body.system === "string" && body.system.trim()) {
    body.system = [{ type: CLAUDE_BLOCK.TEXT, text: body.system }];
  }
  if (body.system && Array.isArray(body.system)) {
    body.system = body.system.map((block, i) => {
      const { cache_control, ...rest } = block;
      if (i === body.system.length - 1) {
        return { ...rest, cache_control: { type: "ephemeral", ttl: "1h" } };
      }
      return rest;
    });
  }

  // 2. Messages: process in optimized passes
  if (body.messages && Array.isArray(body.messages)) {
    const len = body.messages.length;
    const originalLastRole = body.messages[len - 1]?.role;
    let filtered = [];
    const onlyClaudeSignatures = acceptsOnlyClaudeSignatures(provider, body.model);
    const keepServerToolBlocks = acceptsAnthropicTools(provider);
    for (const msg of body.messages) normalizeMessageContent(msg);
    if (keepServerToolBlocks) body.messages = withoutForeignServerTools(body.messages);

    // Pass 1: remove cache_control + filter empty messages
    for (let i = 0; i < len; i++) {
      const msg = body.messages[i];

      // Remove cache_control from content blocks
      if (Array.isArray(msg.content)) {
        for (const block of msg.content) {
          delete block.cache_control;
        }
      }

      // Keep final assistant even if empty, otherwise check valid content
      const isFinalAssistant = i === len - 1 && msg.role === "assistant";
      if (isFinalAssistant || hasValidContent(msg) || (keepServerToolBlocks && hasServerToolBlock(msg))) {
        filtered.push(msg);
      } else if (isAnthropicServing || onlyClaudeSignatures) {
        const thinkingTurn = redactedThinkingTurn(msg, provider, body.model);
        if (thinkingTurn) filtered.push(thinkingTurn);
      }
    }

    // Pass 1.5: Fix tool_use/tool_result ordering
    // Each tool_use must have tool_result in the NEXT message (not same message with other content)
    filtered = fixToolUseOrdering(filtered, { keepServerToolBlocks });
    filtered = ensureTrailingUserTurn(filtered, originalLastRole);

    body.messages = filtered;

    // Check if thinking is enabled AND last message is from user
    const lastMessage = filtered[filtered.length - 1];
    const lastMessageIsUser = lastMessage?.role === "user";

    // DeepSeek models also arrive behind OpenCode Go's /messages transport.
    // They carry the same thinking pass-back constraint as the official
    // DeepSeek provider (verified live 2026-08-15, PR #3332 discussion), so
    // they get the identical keep/placeholder handling below.
    const deepSeekServed =
      provider === "deepseek" ||
      (provider === "opencode-go" && isDeepSeekModel(body?.model));
    const thinkingEnabled = lastMessageIsUser && (
      body.thinking?.type === "enabled" ||
      (deepSeekServed && body.thinking?.type === "adaptive")
    );

    // Pass 2 (reverse): add cache_control to last assistant + handle thinking for Anthropic
    let lastAssistantProcessed = false;
    for (let i = filtered.length - 1; i >= 0; i--) {
      const msg = filtered[i];

      if (msg.role === "assistant" && Array.isArray(msg.content)) {
        // Add cache_control to last non-thinking block of first (from end) assistant with content
        // thinking/redacted_thinking blocks do not support cache_control
        if (!lastAssistantProcessed && msg.content.length > 0) {
          for (let j = msg.content.length - 1; j >= 0; j--) {
            const block = msg.content[j];
            if (block.type !== CLAUDE_BLOCK.THINKING && block.type !== CLAUDE_BLOCK.REDACTED_THINKING) {
              block.cache_control = { type: "ephemeral" };
              lastAssistantProcessed = true;
              break;
            }
          }
        }

        // Handle thinking blocks for Anthropic-compatible endpoints.
        if (onlyClaudeSignatures || provider?.startsWith("anthropic-compatible") || deepSeekServed) {
          let hasToolUse = false;
          let hasKeptThinking = false;

          // DeepSeek (official + opencode-go models): keep existing thinking as-is;
          // add an unsigned placeholder only if missing.
          const kept = [];
          for (const block of msg.content) {
            const isThinking = block.type === CLAUDE_BLOCK.THINKING || block.type === CLAUDE_BLOCK.REDACTED_THINKING;
            if (isThinking) {
              const mustBeClaudes = onlyClaudeSignatures || (!deepSeekServed && block.type === CLAUDE_BLOCK.REDACTED_THINKING);
              const takesDefaultSignature = !mustBeClaudes && !deepSeekServed;
              const isKept = mustBeClaudes
                ? isKeepableClaudeSignature(thinkingSignature(block), provider, body.model)
                : !!String(block.thinking ?? "").trim();
              if (!isKept) continue;
              if (takesDefaultSignature) block.signature = DEFAULT_THINKING_CLAUDE_SIGNATURE;
              hasKeptThinking = true;
              kept.push(block);
              continue;
            }
            if (block.type === CLAUDE_BLOCK.TOOL_USE) hasToolUse = true;
            kept.push(block);
          }
          msg.content = kept;

          if (onlyClaudeSignatures && hasToolUse) {
            const restored = restoreSignedThinking(msg, body, { provider, connectionId, apiKeyId });
            if (restored.length) {
              restoredThinking.push(...restored);
              hasKeptThinking = true;
            }
          }

          // Add thinking block if thinking enabled + has tool_use but no thinking
          if (thinkingEnabled && !hasKeptThinking && hasToolUse) {
            msg.content.unshift(buildThinkingPlaceholder(provider, deepSeekServed));
          }
        }
      }
    }
  }

  // 3. Tools: filter built-in tools for non-Anthropic providers, then handle cache_control
  if (body.tools && Array.isArray(body.tools)) {
    if (provider !== "claude") {
      const declaredTools = body.tools;
      body.tools = declaredTools
        .filter(tool => isClientTool(tool) || acceptsBuiltInTool(provider, tool))
        .map(tool => isClientTool(tool) ? toUntypedClaudeTool(tool) : tool);
      if (forcesToolIn(declaredTools, body.tool_choice) && !forcesToolIn(body.tools, body.tool_choice)) {
        delete body.tool_choice;
      }
    }

    const lastCacheable = lastCacheableToolIndex(body.tools);
    body.tools = body.tools.map((tool, i) => {
      const { cache_control, ...rest } = tool;
      if (i === lastCacheable) {
        return { ...rest, cache_control: { type: "ephemeral", ttl: "1h" } };
      }
      return rest;
    });

    if (body.tools.length === 0) {
      delete body.tools;
      if (!isClaudeNoneChoice(body.tool_choice)) delete body.tool_choice;
    }
  }
  if (!PROVIDERS[provider]?.quirks?.executorAddsTools) body = withoutNoneWhenNoTools(body);

  // Anthropic itself reads images inside tool_result; other Anthropic-compatible
  // endpoints (OpenCode Go, Kimi, DeepSeek, GLM, MiniMax) accept image blocks
  // only as user content and silently drop them inside a tool result. Move a
  // tool's screenshot out of the result and into the same user turn.
  if (provider !== "claude" && !provider?.startsWith("anthropic-compatible")) {
    body = hoistToolResultImages(body);
  }

  // A tool loop's final tool results: cached now, so the next step reads them.
  markTail(body, asksForAutomaticCaching);
  trimMessageMarkers(body);

  // Apply cloaking for OAuth tokens (billing header + fake user ID)
  // session_id in user_id must match X-Claude-Code-Session-Id for fingerprint consistency
  if ((provider === "claude" || provider?.startsWith("anthropic-compatible")) && apiKey) {
    const sid = sessionId || resolveSessionId({ headers: rawHeaders, body, connectionId, scope: "claude" });
    body = applyCloaking(body, apiKey, sid);
  }

  if (restoredThinking.length) body._restoredThinking = restoredThinking;
  else delete body._restoredThinking;
  return body;
}
