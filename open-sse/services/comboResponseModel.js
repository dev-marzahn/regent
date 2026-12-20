function isPlainObject(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function rewritePayloadModel(payload, model) {
  if (!isPlainObject(payload)) return null;
  let changed = false;
  const next = { ...payload };
  if (typeof next.model === "string") {
    next.model = model;
    changed = true;
  }
  if (isPlainObject(next.message) && typeof next.message.model === "string") {
    next.message = { ...next.message, model };
    changed = true;
  }
  if (isPlainObject(next.response) && typeof next.response.model === "string") {
    next.response = { ...next.response, model };
    changed = true;
  }
  return changed ? next : null;
}

function rewriteSseLine(line, model) {
  const hasCarriageReturn = line.endsWith("\r");
  const raw = hasCarriageReturn ? line.slice(0, -1) : line;
  if (!raw.startsWith("data:")) return line;
  const prefix = raw.startsWith("data: ") ? "data: " : "data:";
  const payloadText = raw.slice(prefix.length);
  if (!payloadText.includes('"model"')) return line;
  try {
    const rewritten = rewritePayloadModel(JSON.parse(payloadText), model);
    if (!rewritten) return line;
    return `${prefix}${JSON.stringify(rewritten)}${hasCarriageReturn ? "\r" : ""}`;
  } catch {
    return line;
  }
}

function headersWithoutContentLength(headers) {
  const next = new Headers(headers);
  next.delete("content-length");
  return next;
}

function rewriteSseResponse(response, model) {
  const decoder = new TextDecoder();
  const encoder = new TextEncoder();
  let pending = "";

  const body = response.body.pipeThrough(
    new TransformStream({
      transform(chunk, controller) {
        const text = typeof chunk === "string" ? chunk : decoder.decode(chunk, { stream: true });
        pending += text;
        const lines = pending.split("\n");
        pending = lines.pop();
        if (lines.length > 0) {
          const out = `${lines.map((line) => rewriteSseLine(line, model)).join("\n")}\n`;
          controller.enqueue(encoder.encode(out));
        }
      },
      flush(controller) {
        const tail = pending + decoder.decode();
        pending = "";
        if (tail) {
          controller.enqueue(encoder.encode(rewriteSseLine(tail, model)));
        }
      },
    }),
  );

  return new Response(body, {
    status: response.status,
    statusText: response.statusText,
    headers: headersWithoutContentLength(response.headers),
  });
}

async function rewriteJsonResponse(response, model) {
  const rawText = await response.text();
  let rewritten = null;
  try {
    rewritten = rewritePayloadModel(JSON.parse(rawText), model);
  } catch {
    return new Response(rawText, response);
  }
  if (!rewritten) return new Response(rawText, response);
  return new Response(JSON.stringify(rewritten), {
    status: response.status,
    statusText: response.statusText,
    headers: headersWithoutContentLength(response.headers),
  });
}

export async function rewriteResponseModel(response, model) {
  try {
    if (!response.ok || !response.body) {
      return response;
    }
    const contentType = (response.headers.get("content-type") || "").toLowerCase();
    if (contentType.includes("text/event-stream")) {
      return rewriteSseResponse(response, model);
    }
    if (contentType.includes("application/json") || contentType.includes("+json")) {
      return await rewriteJsonResponse(response, model);
    }
    return response;
  } catch {
    return response;
  }
}
