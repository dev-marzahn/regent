// RTK port: compress tool_result content in LLM request bodies
// Applied in chatCore on the source-format body, before translateRequest.
import { RAW_CAP, MIN_COMPRESS_SIZE, NORMALIZE_MIN_CHARS } from "./constants.js";
import { autoDetectFilter } from "./autodetect.js";
import { safeApply } from "./applyFilter.js";
import { hasFailed } from "./failedToolResult.js";
import { geminiContents, geminiToolTexts } from "./geminiToolTexts.js";

const RE_ANSI_CSI = /\x1b\[[0-?]*[ -/]*[@-~]/g;
const RE_ANSI_OSC = /\x1b\][\s\S]*?(?:\x07|\x1b\\)/g;
const READ_TOOL_NAME_RE = /(?:^|__|[:./])(read|read_file|read_file_v2|readfile|file_read|view|view_file)$/i;

function isReadTool(name) {
  return typeof name === "string" && READ_TOOL_NAME_RE.test(name.trim());
}

export function normalizeToolResult(text) {
  if (typeof text !== "string" || text.length < NORMALIZE_MIN_CHARS) return text;

  let out = text;
  if (out.includes("\x1b")) {
    out = out.replace(RE_ANSI_OSC, "").replace(RE_ANSI_CSI, "");
  }
  out = out.split("\n").map(normalizeLine).join("\n");

  return out.length < text.length ? out : text;
}

function normalizeLine(line) {
  let l = line.endsWith("\r") ? line.slice(0, -1) : line;
  const lastCr = l.lastIndexOf("\r");
  if (lastCr !== -1) l = l.slice(lastCr + 1);
  return l.trimEnd();
}

function recordCalledTools(toolNames, msg, originalNames) {
  const clientName = (name) => originalNames?.get(name) ?? name;
  if (Array.isArray(msg.content)) {
    for (const block of msg.content) {
      if (block?.type === "tool_use" && block.id && block.name) toolNames.set(block.id, clientName(block.name));
    }
  }
  if (Array.isArray(msg.tool_calls)) {
    for (const tc of msg.tool_calls) {
      const name = tc?.function?.name || tc?.custom?.name || tc?.name;
      if (tc?.id && name) toolNames.set(tc.id, name);
    }
  }
  if (msg.type === "function_call" && msg.call_id && msg.name) toolNames.set(msg.call_id, clientName(msg.name));
}

export function compressMessages(body, enabled, originalNames) {
  if (!enabled) return null;
  if (!body) return null;

  if (body.conversationState) {
    return compressKiroFormat(body, originalNames);
  }

  const items = Array.isArray(body.messages) ? body.messages
    : Array.isArray(body.input) ? body.input
    : null;
  if (!items) return compressGeminiFormat(body, originalNames);

  const stats = { bytesBefore: 0, bytesAfter: 0, hits: [] };
  try {
    const toolNames = new Map();
    for (let i = 0; i < items.length; i++) {
      const msg = items[i];
      if (!msg) continue;
      recordCalledTools(toolNames, msg, originalNames);
      if (hasFailed(msg)) continue;

      if (msg.type === "function_call_output") {
        const toolName = toolNames.get(msg.call_id);
        if (typeof msg.output === "string") {
          msg.output = compressText(msg.output, stats, "openai-responses-string", toolName);
        } else if (Array.isArray(msg.output)) {
          for (let k = 0; k < msg.output.length; k++) {
            const part = msg.output[k];
            if (part && part.type === "input_text" && typeof part.text === "string") {
              part.text = compressText(part.text, stats, "openai-responses-array", toolName);
            }
          }
        }
        continue;
      }

      if (msg.role === "tool") {
        const toolName = toolNames.get(msg.tool_call_id) ?? msg.tool_name;
        if (typeof msg.content === "string") {
          msg.content = compressText(msg.content, stats, "openai-tool", toolName);
        } else if (Array.isArray(msg.content)) {
          for (let k = 0; k < msg.content.length; k++) {
            const part = msg.content[k];
            if (part && part.type === "text" && typeof part.text === "string") {
              part.text = compressText(part.text, stats, "openai-tool-array", toolName);
            }
          }
        }
        continue;
      }

      if (!Array.isArray(msg.content)) continue;

      for (let j = 0; j < msg.content.length; j++) {
        const block = msg.content[j];
        if (!block || block.type !== "tool_result") continue;
        if (hasFailed(block)) continue;

        const toolName = toolNames.get(block.tool_use_id);
        if (typeof block.content === "string") {
          block.content = compressText(block.content, stats, "claude-string", toolName);
        } else if (Array.isArray(block.content)) {
          for (let k = 0; k < block.content.length; k++) {
            const part = block.content[k];
            if (part && part.type === "text" && typeof part.text === "string") {
              part.text = compressText(part.text, stats, "claude-array", toolName);
            }
          }
        }
      }
    }
  } catch (e) {
    console.warn("[RTK] compressMessages error:", e.message);
    return null;
  }
  return stats;
}

function compressGeminiFormat(body, originalNames) {
  const contents = geminiContents(body);
  if (!contents) return null;

  const stats = { bytesBefore: 0, bytesAfter: 0, hits: [] };
  try {
    for (const { holder, key, toolName } of geminiToolTexts(contents, originalNames)) {
      holder[key] = compressText(holder[key], stats, "gemini-function-response", toolName);
    }
  } catch (e) {
    console.warn("[RTK] compressGeminiFormat error:", e.message);
    return null;
  }
  return stats;
}

function compressKiroFormat(body, originalNames) {
  const stats = { bytesBefore: 0, bytesAfter: 0, hits: [] };
  try {
    const state = body.conversationState;
    const allMessages = [...(Array.isArray(state?.history) ? state.history : [])];
    if (state?.currentMessage) allMessages.push(state.currentMessage);

    const toolNames = buildKiroToolNameMap(allMessages, originalNames);
    for (const msg of allMessages) {
      const toolResults = msg?.userInputMessage?.userInputMessageContext?.toolResults;
      if (!Array.isArray(toolResults)) continue;

      for (const tr of toolResults) {
        if (tr.status === "error") continue;
        if (!Array.isArray(tr.content)) continue;

        const toolName = toolNames.get(tr.toolUseId);
        for (const part of tr.content) {
          if (part && typeof part.text === "string") {
            part.text = compressText(part.text, stats, "kiro-tool-result", toolName);
          }
        }
      }
    }
  } catch (e) {
    console.warn("[RTK] compressKiroFormat error:", e.message);
    return null;
  }
  return stats;
}

function buildKiroToolNameMap(messages, originalNames) {
  const map = new Map();
  for (const msg of messages) {
    const uses = msg?.assistantResponseMessage?.toolUses;
    if (!Array.isArray(uses)) continue;
    for (const use of uses) {
      if (use?.toolUseId && use?.name) map.set(use.toolUseId, originalNames?.get(use.name) ?? use.name);
    }
  }
  return map;
}

function compressText(text, stats, shape, toolName) {
  const bytesIn = text.length;
  stats.bytesBefore += bytesIn;

  if (bytesIn < MIN_COMPRESS_SIZE || bytesIn > RAW_CAP) {
    stats.bytesAfter += bytesIn;
    return text;
  }

  if (isReadTool(toolName)) {
    stats.bytesAfter += bytesIn;
    return text;
  }

  const base = toolName ? normalizeToolResult(text) : text;
  const fn = autoDetectFilter(base);
  let out = fn ? safeApply(fn, base) : base;

  if (!out || out.length === 0 || out.length >= bytesIn) out = base;
  if (!out || out.length === 0 || out.length >= bytesIn) {
    stats.bytesAfter += bytesIn;
    return text;
  }

  stats.bytesAfter += out.length;
  stats.hits.push({
    shape,
    filter: fn && out !== base ? fn.filterName || fn.name : "normalize",
    saved: bytesIn - out.length
  });
  return out;
}

// Convenience: format a log line from stats
export function formatRtkLog(stats) {
  if (!stats || !stats.hits || stats.hits.length === 0) return null;
  const saved = stats.bytesBefore - stats.bytesAfter;
  const pct = stats.bytesBefore > 0 ? ((saved / stats.bytesBefore) * 100).toFixed(1) : "0";
  const filters = Array.from(new Set(stats.hits.map(h => h.filter))).join(",");
  return `[RTK] saved ${saved}B / ${stats.bytesBefore}B (${pct}%) via [${filters}] hits=${stats.hits.length}`;
}
