const encoder = new TextEncoder();

export function crc32(bytes) {
  let crc = 0xffffffff;
  for (const byte of bytes) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit++) {
      crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0);
    }
  }
  return (crc ^ 0xffffffff) >>> 0;
}

export function concatBytes(chunks) {
  const output = new Uint8Array(chunks.reduce((size, chunk) => size + chunk.byteLength, 0));
  let offset = 0;
  for (const chunk of chunks) {
    output.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return output;
}

export function applyChecksums(bytes) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  view.setUint32(8, crc32(bytes.subarray(0, 8)), false);
  view.setUint32(bytes.byteLength - 4, crc32(bytes.subarray(0, bytes.byteLength - 4)), false);
  return bytes;
}

function encodeHeader(name, value) {
  const nameBytes = encoder.encode(name);
  const valueBytes = encoder.encode(value);
  const bytes = new Uint8Array(1 + nameBytes.length + 3 + valueBytes.length);
  let offset = 0;
  bytes[offset++] = nameBytes.length;
  bytes.set(nameBytes, offset);
  offset += nameBytes.length;
  bytes[offset++] = 7;
  new DataView(bytes.buffer).setUint16(offset, valueBytes.length, false);
  offset += 2;
  bytes.set(valueBytes, offset);
  return bytes;
}

export function kiroFrameFromEntries(entries, payload) {
  const headers = concatBytes(entries.map(([name, value]) => encodeHeader(name, value)));
  const payloadBytes = encoder.encode(JSON.stringify(payload));
  const totalLength = 12 + headers.byteLength + payloadBytes.byteLength + 4;
  const out = new Uint8Array(totalLength);
  const view = new DataView(out.buffer);
  view.setUint32(0, totalLength, false);
  view.setUint32(4, headers.byteLength, false);
  out.set(headers, 12);
  out.set(payloadBytes, 12 + headers.byteLength);
  return applyChecksums(out);
}

export function kiroFrame(eventType, payload) {
  return kiroFrameFromEntries([[":event-type", eventType]], payload);
}

export function kiroResponse(frames, status = 200) {
  return new Response(
    new ReadableStream({
      start(controller) {
        for (const value of frames) controller.enqueue(value);
        controller.close();
      },
    }),
    { status, statusText: status === 200 ? "OK" : "Upstream Error" },
  );
}

export function controlledKiroResponse(frames = []) {
  let controller;
  const value = new Response(
    new ReadableStream({
      start(streamController) {
        controller = streamController;
        for (const item of frames) controller.enqueue(item);
      },
    }),
    { status: 200 },
  );
  return {
    value,
    enqueue(item) {
      controller.enqueue(item);
    },
    close() {
      controller.close();
    },
  };
}
