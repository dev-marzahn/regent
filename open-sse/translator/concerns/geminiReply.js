import { GEMINI_FINISH, GEMINI_ROLE, OPENAI_FINISH } from "../schema/index.js";
import { argumentsOfFinishedCall, isWholeBeforeError } from "./callArguments.js";
import { toGeminiError } from "./geminiError.js";
import { isObject, nonempty } from "./geminiValues.js";
import { safeParseJSON } from "./json.js";
import { imageParts } from "./imageParts.js";
import { toGeminiUsageMetadata } from "./usage.js";

const GEMINI_FINISH_BY_CHAT_FINISH = {
  [OPENAI_FINISH.LENGTH]: GEMINI_FINISH.MAX_TOKENS,
  [OPENAI_FINISH.CONTENT_FILTER]: GEMINI_FINISH.SAFETY,
  error: GEMINI_FINISH.OTHER,
};

function functionCallParts(calls) {
  if (!Array.isArray(calls)) return [];
  const parts = [];
  for (const call of calls) {
    if (!nonempty(call?.function?.name)) continue;
    const {
      id,
      function: { name, arguments: raw },
    } = call;
    const args = argumentsOfFinishedCall(raw);
    if (args) parts.push({ functionCall: { ...(nonempty(id) && { id }), name, args } });
  }
  return parts;
}

function pendingCalls() {
  const byIndex = new Map();
  const byId = new Map();
  const calls = [];
  let latest;

  function append(delta) {
    if (!isObject(delta?.function)) return;
    const { index, function: fragment } = delta;
    const indexed = Number.isSafeInteger(index) && index >= 0;
    const id = nonempty(delta.id) ? delta.id : undefined;
    let call = byId.get(id) ?? byIndex.get(index);
    if (!indexed && !id && !nonempty(fragment.name)) call = latest;
    if (!call || (id && call.id && id !== call.id)) {
      call = { function: { name: "", arguments: "" } };
      calls.push(call);
    }
    latest = call;
    if (indexed) byIndex.set(index, call);
    if (id) {
      call.id = id;
      byId.set(id, call);
    }
    if (nonempty(fragment.name) && (!call.function.name || call.function.arguments === "")) {
      call.function.name += fragment.name;
    }
    const args = fragment.arguments;
    if (args === undefined) return;
    if (typeof args !== "string") call.function.arguments = null;
    else if (call.function.arguments !== null) call.function.arguments += args;
  }

  return {
    add(deltas) {
      if (Array.isArray(deltas)) deltas.forEach(append);
    },
    drain() {
      latest = undefined;
      byId.clear();
      byIndex.clear();
      return calls.splice(0);
    },
  };
}

function candidate(message, finish, streaming) {
  const parts = [];
  if (message.reasoning_content) parts.push({ text: message.reasoning_content, thought: true });
  const besideText = [...imageParts(message.images), ...functionCallParts(message.tool_calls)];
  const answer = [message.content, typeof message.refusal === "string" && message.refusal];
  const textParts = answer.filter(Boolean).map((text) => ({ text }));
  if (!textParts.length && !streaming && !besideText.length) textParts.push({ text: "" });
  parts.push(...textParts, ...besideText);
  if (!parts.length && !finish) return null;
  if (!parts.length) parts.push({ text: "" });
  const result = { content: { role: GEMINI_ROLE.MODEL, parts }, index: 0 };
  if (finish) result.finishReason = GEMINI_FINISH_BY_CHAT_FINISH[finish] ?? GEMINI_FINISH.STOP;
  return result;
}

export function geminiChatReply(body, model) {
  const choice = body.choices?.[0];
  if (body.candidates || body.error || !choice) return body;
  const message = isObject(choice.message) ? choice.message : {};
  return {
    candidates: [candidate(message, choice.finish_reason || "stop", false)],
    modelVersion: body.model || model,
    ...(body.usage && { usageMetadata: toGeminiUsageMetadata(body.usage) }),
  };
}

export function transformOpenAISSEToGeminiSSE(response, model) {
  if (!response.ok || !response.body) return response;
  const decoder = new TextDecoder();
  const encoder = new TextEncoder();
  const pending = pendingCalls();
  let remainder = "";

  function send(controller, event) {
    controller.enqueue(encoder.encode(`data: ${JSON.stringify(event)}\r\n\r\n`));
  }

  function emit(controller, message, finish, chunk) {
    const item = candidate(message, finish, true);
    if (!item) return;
    const result = { candidates: [item] };
    if (finish && chunk.usage) {
      result.usageMetadata = toGeminiUsageMetadata(chunk.usage);
      result.modelVersion = chunk.model || model;
    }
    send(controller, result);
  }

  const sendCalls = (controller, calls) => emit(controller, { tool_calls: calls });

  function convertLine(line, controller) {
    if (!line.startsWith("data:")) return;
    const chunk = safeParseJSON(line.slice(5).trim(), null);
    if (chunk?.error) {
      const calls = pending.drain();
      sendCalls(
        controller,
        calls.filter((call) => isWholeBeforeError(call.function.arguments)),
      );
      send(controller, { error: toGeminiError(chunk.error) });
    }
    const choice = chunk?.choices?.[0];
    if (!choice) return;
    const delta = isObject(choice.delta) ? choice.delta : {};
    const finish = choice.finish_reason;
    pending.add(delta.tool_calls);
    emit(controller, { ...delta, tool_calls: finish ? pending.drain() : undefined }, finish, chunk);
  }

  const stream = new TransformStream({
    transform(chunk, controller) {
      const lines = (remainder + decoder.decode(chunk, { stream: true })).split("\n");
      remainder = lines.pop();
      for (const line of lines) convertLine(line, controller);
    },
    flush(controller) {
      convertLine(remainder + decoder.decode(), controller);
      sendCalls(controller, pending.drain());
    },
  });
  return new Response(response.body.pipeThrough(stream), {
    headers: {
      "Content-Type": "text/event-stream",
      "Cache-Control": "no-cache",
      "Access-Control-Allow-Origin": "*",
    },
  });
}
