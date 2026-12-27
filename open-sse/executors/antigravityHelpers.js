import crypto from "crypto";
import { isClaudeModel } from "../translator/concerns/claudeModel.js";

const ANTIGRAVITY_IDE_REQUEST_ID_RE = /^agent\/[^/]+\/\d+\/[^/]+\/\d+$/;
const SSE_DATA_LINE_RE = /^data:[ \t]*\S/m;

function uuidFromSeed(seed) {
  const bytes = crypto.createHash("sha256").update(String(seed || "antigravity")).digest().subarray(0, 16);
  bytes[6] = (bytes[6] & 0x0f) | 0x50;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = bytes.toString("hex");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

function buildIdentityLabels(trajectoryId, step, isClaude) {
  const usedClaude = String(Boolean(isClaude));
  return {
    last_step_index: String(Math.max(0, step - 1)),
    trajectory_id: trajectoryId,
    used_claude: usedClaude,
    used_claude_conservative: usedClaude,
  };
}

export function buildIdeIdentity({ body, request, credentials, model, requestType }) {
  const incoming = body?.requestId;
  if (ANTIGRAVITY_IDE_REQUEST_ID_RE.test(incoming || "")) {
    const parts = incoming.split("/");
    const step = Number.parseInt(parts[4], 10);
    return {
      requestId: incoming,
      labels: buildIdentityLabels(parts[3], Number.isFinite(step) ? step : 1, isClaudeModel(model)),
    };
  }

  const sessionId = request?.sessionId || body?.request?.sessionId || credentials?._clientSessionId || credentials?.connectionId || credentials?.email || "anonymous";
  const conversationId = uuidFromSeed(`antigravity:conversation:${sessionId}`);
  const trajectoryId = uuidFromSeed(`antigravity:trajectory:${sessionId}:${model}:${requestType}`);
  const contentCount = Array.isArray(request?.contents) ? request.contents.length : 1;
  const step = Math.max(1, contentCount * 2 - 1);
  return {
    requestId: `agent/${conversationId}/${Date.now()}/${trajectoryId}/${step}`,
    labels: buildIdentityLabels(trajectoryId, step, isClaudeModel(model)),
  };
}

function readWithDeadline(reader, remainingMs) {
  if (remainingMs <= 0) {
    return Promise.reject(new Error("stream-readiness-timeout"));
  }
  let timer = null;
  return Promise.race([
    reader.read(),
    new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error("stream-readiness-timeout")), remainingMs);
    }),
  ]).finally(() => {
    clearTimeout(timer);
  });
}

export async function peekFirstSseEvent(response, timeoutMs) {
  const body = response?.body;
  if (!body || typeof body.getReader !== "function") return { response, timedOut: false };

  const reader = body.getReader();
  const decoder = new TextDecoder();
  const bufferedChunks = [];
  const deadline = Date.now() + timeoutMs;
  let pendingText = "";
  let sawDataEvent = false;

  try {
    while (!sawDataEvent) {
      const remainingMs = deadline - Date.now();
      const { done, value } = await readWithDeadline(reader, remainingMs);
      if (done) {
        pendingText += decoder.decode();
        sawDataEvent = SSE_DATA_LINE_RE.test(pendingText.replace(/\r\n/g, "\n").replace(/\r/g, "\n"));
        break;
      }
      bufferedChunks.push(value);
      pendingText += decoder.decode(value, { stream: true });
      const normalized = pendingText.replace(/\r\n/g, "\n").replace(/\r/g, "\n");
      if (SSE_DATA_LINE_RE.test(normalized)) {
        sawDataEvent = true;
        break;
      }
      const lastNewline = normalized.lastIndexOf("\n");
      if (lastNewline >= 0) {
        pendingText = normalized.slice(lastNewline + 1);
      }
    }
  } catch (error) {
    try { await reader.cancel(); } catch {}
    if (error?.name === "AbortError") throw error;
    return {
      response,
      timedOut: error?.message === "stream-readiness-timeout",
      failed: true,
    };
  }

  if (!sawDataEvent) {
    try { await reader.cancel(); } catch {}
    return { response, timedOut: false, failed: true };
  }

  const stream = new ReadableStream({
    start(controller) {
      for (const chunk of bufferedChunks) controller.enqueue(chunk);
    },
    async pull(controller) {
      try {
        const { done, value } = await reader.read();
        if (done) controller.close();
        else controller.enqueue(value);
      } catch (error) {
        controller.error(error);
      }
    },
    cancel(reason) {
      return reader.cancel(reason);
    },
  });
  return {
    response: new Response(stream, {
      status: response.status,
      statusText: response.statusText,
      headers: response.headers,
    }),
    timedOut: false,
  };
}
