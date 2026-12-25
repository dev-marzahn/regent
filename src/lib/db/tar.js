const TAR_BLOCK = 512;
const SIZE_OFFSET = 124;
const LARGEST_OCTAL_SIZE = 0o77777777777;
const BINARY_SIZE_MARK = 0x80;
const REGULAR_FILE = 0x30;

export class TarError extends Error {}

function writeOctal(buf, value, offset, length) {
  const str = value.toString(8).padStart(length - 1, "0");
  buf.write(str, offset, length - 1, "ascii");
  buf[offset + length - 1] = 0;
}

function writeSize(header, size) {
  if (size <= LARGEST_OCTAL_SIZE) {
    writeOctal(header, size, SIZE_OFFSET, 12);
    return;
  }
  header[SIZE_OFFSET] = BINARY_SIZE_MARK;
  header.writeBigUInt64BE(BigInt(size), SIZE_OFFSET + 4);
}

function readText(header, offset, length) {
  return header
    .subarray(offset, offset + length)
    .toString("ascii")
    .replace(/\0.*$/, "");
}

function readSize(header) {
  if (header[SIZE_OFFSET] === BINARY_SIZE_MARK) {
    return Number(header.readBigUInt64BE(SIZE_OFFSET + 4));
  }
  const octal = readText(header, SIZE_OFFSET, 12).trim();
  return /^[0-7]+$/.test(octal) ? parseInt(octal, 8) : NaN;
}

function checksumOf(header) {
  let sum = 0;
  for (let i = 0; i < TAR_BLOCK; i++) sum += i >= 148 && i < 156 ? 0x20 : header[i];
  return sum;
}

function isZero(buf) {
  return buf.every((byte) => byte === 0);
}

function paddingAfter(size) {
  return (TAR_BLOCK - (size % TAR_BLOCK)) % TAR_BLOCK;
}

function headerFor({ name, size }, mtime) {
  const header = Buffer.alloc(TAR_BLOCK);
  header.write(name, 0, Math.min(name.length, 100), "ascii");
  writeOctal(header, 0o600, 100, 8);
  writeOctal(header, 0, 108, 8);
  writeOctal(header, 0, 116, 8);
  writeSize(header, size);
  writeOctal(header, mtime, 136, 12);
  header[156] = REGULAR_FILE;
  header.write("ustar\0", 257, 6, "ascii");
  header.write("00", 263, 2, "ascii");
  header.write(checksumOf(header).toString(8).padStart(6, "0"), 148, 6, "ascii");
  header[155] = 0x20;
  return header;
}

export async function* packTar(entries) {
  const mtime = Math.floor(Date.now() / 1000);
  for (const entry of entries) {
    yield headerFor(entry, mtime);
    yield* entry.content;
    yield Buffer.alloc(paddingAfter(entry.size));
  }
  yield Buffer.alloc(TAR_BLOCK * 2);
}

function byteReader(source) {
  const chunks = source[Symbol.asyncIterator]();
  let rest = Buffer.alloc(0);

  async function* take(size) {
    let missing = size;
    while (missing > 0) {
      if (rest.length === 0) {
        const { value, done } = await chunks.next();
        if (done) throw new TarError("Truncated tar archive");
        rest = value;
      }
      const chunk = rest.subarray(0, missing);
      rest = rest.subarray(chunk.length);
      missing -= chunk.length;
      yield chunk;
    }
  }

  async function* takeAll() {
    yield rest;
    yield* chunks;
  }

  return { take, takeAll };
}

export async function readAll(content) {
  const chunks = [];
  for await (const chunk of content) chunks.push(chunk);
  return Buffer.concat(chunks);
}

export async function* readTar(source) {
  const reader = byteReader(source);
  for (;;) {
    const header = await readAll(reader.take(TAR_BLOCK));
    if (isZero(header)) break;
    if (parseInt(readText(header, 148, 8), 8) !== checksumOf(header)) {
      throw new TarError("Invalid tar header checksum");
    }
    const size = readSize(header);
    if (header[156] !== REGULAR_FILE || !Number.isSafeInteger(size)) {
      throw new TarError("Unrecognized tar entry");
    }
    const content = reader.take(size);
    yield { name: readText(header, 0, 100), size, content };
    await readAll(reader.take(paddingAfter(size)));
  }
  for await (const chunk of reader.takeAll()) {
    if (!isZero(chunk)) throw new TarError("Trailing non-zero bytes in tar archive");
  }
}
