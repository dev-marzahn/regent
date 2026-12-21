import { ANTHROPIC_BETA, splitBetaFlags } from "../providers/shared.js";
import { detectClaudeCodeRequest } from "./claudeCodeDetection.js";

const BETA = ANTHROPIC_BETA;

function canonicalModel(model = "") {
  return String(model)
    .toLowerCase()
    .replace(/\[[^\]]*\]$/, "")
    .split("/")
    .pop();
}

function isHeavyAgentModel(model) {
  return /^claude-(opus|sonnet)/.test(canonicalModel(model));
}

function shouldDropRedactThinking(body) {
  const display = body?.thinking?.display;
  return display === "summarized" || display === "updates";
}

function bodyHasMidConversationSystem(body) {
  if (!Array.isArray(body?.messages)) return false;
  let sawUser = false;
  for (const message of body.messages) {
    if (message?.role === "user") sawUser = true;
    else if (message?.role === "system" && sawUser) return true;
  }
  return false;
}

function bodyHasMessageOutputConfig(body) {
  return (
    Array.isArray(body?.messages) &&
    body.messages.some(
      (message) => message && typeof message === "object" && "output_config" in message,
    )
  );
}

function bodyHasClearAt(body) {
  if (!Array.isArray(body?.messages)) return false;
  return body.messages.some(
    (message) =>
      message?.clear_at != null ||
      (Array.isArray(message?.content) && message.content.some((block) => block?.clear_at != null)),
  );
}

function bodyHasStructuredOutput(body) {
  return (
    body?.output_config?.format?.type === "json_schema" ||
    (body?.response_format && typeof body.response_format === "object")
  );
}

function bodyHasToolType(body, predicate) {
  return (
    Array.isArray(body?.tools) &&
    body.tools.some((tool) =>
      predicate(String(tool?.type || "").toLowerCase(), String(tool?.name || "").toLowerCase()),
    )
  );
}

function bodyHas1hCacheTtl(body) {
  const hasTtl = (value) => value?.cache_control?.ttl === "1h";
  if (Array.isArray(body?.system) && body.system.some(hasTtl)) return true;
  if (Array.isArray(body?.tools) && body.tools.some(hasTtl)) return true;
  if (!Array.isArray(body?.messages)) return false;
  return body.messages.some(
    (message) => Array.isArray(message?.content) && message.content.some(hasTtl),
  );
}

const always = () => true;
const askedOr = (flag, predicate) => (context) =>
  context.requested.includes(flag) || predicate(context);
const asked = (flag) => askedOr(flag, () => false);
const unlessThinkingDisabled = (rule) => (context) =>
  context.body?.thinking?.type !== "disabled" && rule(context);

const BETA_PROFILE = [
  [BETA.CLAUDE_CODE, always],
  [BETA.OAUTH, ({ oauth }) => oauth],
  [BETA.CONTEXT_1M, askedOr(BETA.CONTEXT_1M, ({ model }) => /\[1m\]/i.test(String(model)))],
  [BETA.INTERLEAVED_THINKING, always],
  [BETA.THINKING_TOKEN_COUNT, always],
  [BETA.CONTEXT_MANAGEMENT, always],
  [BETA.MID_CONVERSATION_SYSTEM, ({ midConversation }) => midConversation],
  [
    BETA.MID_CONVERSATION_TOOL_CHANGES,
    ({ sonnet5, firstParty, heavy, midConversation }) =>
      !sonnet5 && ((firstParty && heavy) || midConversation),
  ],
  [
    BETA.MID_CONVERSATION_OUTPUT_CONFIG,
    askedOr(BETA.MID_CONVERSATION_OUTPUT_CONFIG, ({ body }) => bodyHasMessageOutputConfig(body)),
  ],
  [
    BETA.PER_TURN_CONTROL,
    askedOr(BETA.PER_TURN_CONTROL, ({ model }) => {
      const id = canonicalModel(model);
      return id === "claude-opus-5-6" || id === "claude-opus-5-5" || /fable-5-1/.test(id);
    }),
  ],
  [BETA.TIMING, asked(BETA.TIMING)],
  [BETA.INLINE_TOOLS, askedOr(BETA.INLINE_TOOLS, ({ firstParty, heavy }) => firstParty && heavy)],
  [
    BETA.ADVISOR_TOOL,
    askedOr(
      BETA.ADVISOR_TOOL,
      ({ firstParty, heavy, body }) =>
        (firstParty && heavy) ||
        bodyHasToolType(
          body,
          (type, name) => type.startsWith("advisor_") || name.startsWith("advisor_"),
        ),
    ),
  ],
  [
    BETA.ADVANCED_TOOL_USE,
    askedOr(
      BETA.ADVANCED_TOOL_USE,
      ({ heavy, body }) =>
        heavy ||
        bodyHasToolType(
          body,
          (type, name) => type.includes("tool_search") || name.includes("tool_search"),
        ),
    ),
  ],
  [
    BETA.MID_CONVERSATION_CLEAR_AT,
    askedOr(BETA.MID_CONVERSATION_CLEAR_AT, ({ body }) => bodyHasClearAt(body)),
  ],
  [
    BETA.DANGEROUS_TOOL_USE,
    askedOr(BETA.DANGEROUS_TOOL_USE, ({ body }) => Boolean(body?.safeguards)),
  ],
  [BETA.EFFORT, ({ heavy }) => heavy],
  [
    BETA.SERVER_SIDE_FALLBACK,
    askedOr(BETA.SERVER_SIDE_FALLBACK, ({ body }) => Boolean(body?.fallbacks)),
  ],
  [
    BETA.FALLBACK_CREDIT,
    askedOr(
      BETA.FALLBACK_CREDIT,
      ({ oauth, body }) =>
        Boolean(body?.fallback_credit_token) || (oauth && Boolean(body?.fallbacks)),
    ),
  ],
  [
    BETA.STRUCTURED_OUTPUTS,
    askedOr(BETA.STRUCTURED_OUTPUTS, ({ body }) => bodyHasStructuredOutput(body)),
  ],
  [
    BETA.THINKING_BINDING,
    askedOr(BETA.THINKING_BINDING, ({ body }) => Boolean(body?.thinking?.block_binding)),
  ],
  [
    BETA.THINKING_DISPLAY_UPDATES,
    unlessThinkingDisabled(
      askedOr(BETA.THINKING_DISPLAY_UPDATES, ({ body }) => body?.thinking?.display === "updates"),
    ),
  ],
  [BETA.THINKING_RESUMPTION, asked(BETA.THINKING_RESUMPTION)],
  [BETA.FAST_MODE, askedOr(BETA.FAST_MODE, ({ body }) => body?.speed === "fast")],
  [BETA.AFK_MODE, asked(BETA.AFK_MODE)],
  [
    BETA.EXTENDED_CACHE_TTL,
    askedOr(BETA.EXTENDED_CACHE_TTL, ({ oauth, body }) => oauth || bodyHas1hCacheTtl(body)),
  ],
  [
    BETA.PROMPT_CACHING_EVICT,
    askedOr(BETA.PROMPT_CACHING_EVICT, ({ body }) => Boolean(body?.evict_on_complete)),
  ],
  [BETA.CACHE_DIAGNOSIS, askedOr(BETA.CACHE_DIAGNOSIS, ({ body }) => Boolean(body?.diagnostics))],
];

function nativeClientFlags({ confirmedNative, requested, body, oauth }) {
  if (!confirmedNative) return [];
  const flags = requested.filter(
    (flag) => flag !== BETA.REDACT_THINKING || !shouldDropRedactThinking(body),
  );
  if (oauth && !flags.includes(BETA.OAUTH)) {
    const index = flags.indexOf(BETA.CLAUDE_CODE);
    flags.splice(index >= 0 ? index + 1 : 0, 0, BETA.OAUTH);
  }
  return flags;
}

export function selectClaudeBeta(model = "", body = null, options = {}) {
  const { oauth = false, clientBeta = "", rawHeaders = null, firstParty = false } = options;
  const confirmedNative = detectClaudeCodeRequest(rawHeaders || {}, body).confirmed;
  const requested = splitBetaFlags(clientBeta);
  const flags = nativeClientFlags({ confirmedNative, requested, body, oauth });
  const midConversation =
    bodyHasMidConversationSystem(body) || requested.includes(BETA.MID_CONVERSATION_SYSTEM);
  const context = {
    model,
    body,
    requested,
    oauth,
    firstParty,
    midConversation,
    heavy: isHeavyAgentModel(model),
    sonnet5: /^claude-sonnet-5($|-)/.test(canonicalModel(model)),
  };

  const profile = BETA_PROFILE.filter(([, applies]) => applies(context)).map(([flag]) => flag);
  return [...new Set([...flags, ...profile, ...requested])].join(",");
}
