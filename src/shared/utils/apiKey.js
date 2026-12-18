import { randomBytes, randomInt } from "node:crypto";

const KEY_ID_ALPHABET = "abcdefghijklmnopqrstuvwxyz0123456789";
const KEY_ID_LENGTH = 24;

export function generateApiKeyWithMachine(machineId) {
  let keyId = "";
  for (let i = 0; i < KEY_ID_LENGTH; i++) {
    keyId += KEY_ID_ALPHABET[randomInt(KEY_ID_ALPHABET.length)];
  }
  const tail = randomBytes(4).toString("hex");
  return { key: `sk-${machineId}-${keyId}-${tail}`, keyId };
}
