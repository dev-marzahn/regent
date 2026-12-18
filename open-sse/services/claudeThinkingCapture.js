import { MAX_ENTRY_CHARS } from "./claudeThinkingStore.js";

const MAX_BUFFERED_CHARS = 4 * MAX_ENTRY_CHARS;
const THINKING_TYPES = new Set(["thinking", "redacted_thinking"]);
const KEPT_TYPES = new Set([...THINKING_TYPES, "tool_use"]);

function keptBlock(block) {
  if (!KEPT_TYPES.has(block?.type)) return null;
  return block.type === "tool_use" ? { type: block.type, id: block.id } : { ...block };
}

function createSseCollector() {
  const decoder = new TextDecoder();
  const blocks = new Map();
  let model = null;
  let pending = "";
  let chars = 0;
  let abandoned = false;

  const abandon = () => {
    abandoned = true;
    blocks.clear();
    pending = "";
  };

  const grow = (amount) => {
    chars += amount;
    if (chars > MAX_ENTRY_CHARS) abandon();
  };

  const append = (block, field, text) => {
    if (typeof text !== "string") return;
    block[field] = (block[field] || "") + text;
    grow(text.length);
  };

  const onEvent = (event) => {
    if (event.type === "message_start") {
      model = event.message?.model || null;
      return;
    }
    if (event.type === "content_block_start") {
      const block = keptBlock(event.content_block);
      if (!block) return;
      if (!Number.isSafeInteger(event.index) || blocks.size >= 4096) return abandon();
      blocks.set(event.index, block);
      grow(JSON.stringify(block).length);
      return;
    }
    if (event.type !== "content_block_delta") return;
    const block = blocks.get(event.index);
    if (!block) return;
    if (event.delta?.type === "thinking_delta" && block.type === "thinking")
      append(block, "thinking", event.delta.thinking);
    else if (event.delta?.type === "signature_delta" && block.type === "thinking")
      append(block, "signature", event.delta.signature);
  };

  const onLine = (line) => {
    if (abandoned || !line.startsWith("data:")) return;
    try {
      onEvent(JSON.parse(line.slice(5)));
    } catch {
      return;
    }
  };

  return {
    push(chunk) {
      if (abandoned) return;
      pending += decoder.decode(chunk, { stream: true });
      const lines = pending.split("\n");
      pending = lines.pop();
      lines.forEach(onLine);
      if (pending.length > MAX_BUFFERED_CHARS) abandon();
    },
    finish() {
      if (abandoned) return null;
      onLine(pending + decoder.decode());
      return abandoned ? null : { model, content: [...blocks.values()] };
    },
  };
}

function createJsonCollector() {
  const decoder = new TextDecoder();
  let text = "";
  let abandoned = false;

  return {
    push(chunk) {
      if (abandoned) return;
      text += decoder.decode(chunk, { stream: true });
      if (text.length > MAX_BUFFERED_CHARS) {
        abandoned = true;
        text = "";
      }
    },
    finish() {
      if (abandoned) return null;
      try {
        const message = JSON.parse(text + decoder.decode());
        const content = Array.isArray(message.content)
          ? message.content.map(keptBlock).filter(Boolean)
          : [];
        return { model: message.model || null, content };
      } catch {
        return null;
      }
    },
  };
}

export function tapSignedThinking(response, onMessage) {
  if (!response.body) return response;
  const isSse = (response.headers.get("content-type") || "").includes("text/event-stream");
  const collector = isSse ? createSseCollector() : createJsonCollector();
  const body = response.body.pipeThrough(
    new TransformStream({
      transform(chunk, controller) {
        collector.push(chunk);
        controller.enqueue(chunk);
      },
      flush() {
        const message = collector.finish();
        if (message) onMessage(message);
      },
    }),
  );
  return new Response(body, {
    status: response.status,
    statusText: response.statusText,
    headers: response.headers,
  });
}
