import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { getDataDir } from "@/lib/dataDir";

const WINNER_RETRY_ATTEMPTS = 20;
const WINNER_RETRY_DELAY_MS = 25;

export function readSecretFile(filePath, retryDelayMs = WINNER_RETRY_DELAY_MS) {
  for (let attempt = 0; ; attempt++) {
    try {
      const value = fs.readFileSync(filePath, "utf8").trim();
      if (value) return value;
    } catch (err) {
      if (err?.code !== "ENOENT") throw err;
      if (attempt === 0) return null;
    }
    if (attempt === WINNER_RETRY_ATTEMPTS) {
      throw new Error(`Secret file ${filePath} exists but is empty`);
    }
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, retryDelayMs);
  }
}

export function loadOrCreateSecretFile(name, options = {}) {
  const dir = options.dir ?? getDataDir();
  const filePath = path.join(dir, name);
  const existing = readSecretFile(filePath, options.retryDelayMs);
  if (existing) return existing;

  fs.mkdirSync(dir, { recursive: true });
  const generated = options.generate ? options.generate() : crypto.randomBytes(32).toString("hex");
  const temporary = `${filePath}.${crypto.randomUUID()}.tmp`;
  const fd = fs.openSync(temporary, "wx", 0o600);
  try {
    try {
      fs.writeFileSync(fd, generated);
      fs.fchmodSync(fd, 0o600);
    } finally {
      fs.closeSync(fd);
    }
    fs.linkSync(temporary, filePath);
  } catch (err) {
    if (err?.code !== "EEXIST") throw err;
    const winner = readSecretFile(filePath, options.retryDelayMs);
    if (!winner) throw err;
    return winner;
  } finally {
    try {
      fs.unlinkSync(temporary);
    } catch (err) {
      if (err?.code !== "ENOENT") console.warn("Could not remove temporary secret file", err?.code);
    }
  }
  options.onCreate?.();
  return generated.trim();
}
