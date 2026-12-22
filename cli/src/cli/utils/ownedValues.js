const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");
const { isDeepStrictEqual } = require("node:util");
const { PROVIDER_KEYS } = require("./brand");

const OWNER_ONLY = 0o600;
const REGENT_PORTS = ["20127", "20128"];
const LOOPBACK_HOSTS = ["localhost", "127.0.0.1", "0.0.0.0", "[::1]"];
const GENERATED_KEY = /^(sk_9router|sk-[0-9a-f]{16}-[a-z0-9]{6,24}-[0-9a-f]{8}|sk-[a-z0-9]{8})$/;

const isObject = (value) => value !== null && typeof value === "object" && !Array.isArray(value);
const pickValues = (values, isPicked) =>
  Object.fromEntries(
    Object.entries(values).filter(([slot, value]) => value !== undefined && isPicked(slot, value)),
  );

const recordPath = (dataDir) => path.join(dataDir, "cli-tool-values.json");

function readRecord(dataDir) {
  try {
    const record = JSON.parse(fs.readFileSync(recordPath(dataDir), "utf8"));
    return isObject(record) ? record : {};
  } catch {
    return {};
  }
}

function writeRecordInPlace(dataDir, text) {
  fs.writeFileSync(recordPath(dataDir), text, { mode: OWNER_ONLY });
}

function writeRecord(dataDir, record) {
  const text = JSON.stringify(record, null, 2);
  const draft = `${recordPath(dataDir)}.${crypto.randomUUID()}.tmp`;
  try {
    fs.mkdirSync(dataDir, { recursive: true });
    fs.writeFileSync(draft, text, { mode: OWNER_ONLY, flag: "wx" });
    fs.renameSync(draft, recordPath(dataDir));
  } catch {
    fs.rmSync(draft, { force: true });
    writeRecordInPlace(dataDir, text);
  }
}

function updateRecord(dataDir, file, entry) {
  const record = readRecord(dataDir);
  const key = path.resolve(file);
  if (!entry && !Object.hasOwn(record, key)) return;
  if (entry) record[key] = entry;
  else delete record[key];
  try {
    writeRecord(dataDir, record);
  } catch (error) {
    console.warn(`Could not record which tool settings are Regent's (${error.code})`);
  }
}

function fingerprint(salt, value) {
  const sortedKeys = (_key, part) =>
    isObject(part)
      ? Object.fromEntries(Object.entries(part).sort(([a], [b]) => (a < b ? -1 : 1)))
      : part;
  return crypto.createHmac("sha256", salt).update(JSON.stringify(value, sortedKeys)).digest("hex");
}

function readOwned(dataDir, file, values) {
  const entry = readRecord(dataDir)[path.resolve(file)];
  if (!isObject(entry) || typeof entry.salt !== "string" || !isObject(entry.fingerprints)) {
    return null;
  }
  return pickValues(
    values,
    (slot, value) =>
      Object.hasOwn(entry.fingerprints, slot) &&
      entry.fingerprints[slot] === fingerprint(entry.salt, value),
  );
}

function saveOwned(dataDir, file, owned) {
  const slots = Object.entries(owned);
  if (slots.length === 0) return updateRecord(dataDir, file, null);
  const salt = crypto.randomBytes(16).toString("hex");
  const fingerprints = Object.fromEntries(
    slots.map(([slot, value]) => [slot, fingerprint(salt, value)]),
  );
  updateRecord(dataDir, file, { salt, fingerprints });
}

function copyOwned(dataDir, fromFile, toFile) {
  updateRecord(dataDir, toFile, readRecord(dataDir)[path.resolve(fromFile)]);
}

function claimWritten({ before, after, owned }) {
  return pickValues(
    after,
    (slot, value) => Object.hasOwn(owned, slot) || !isDeepStrictEqual(before[slot], value),
  );
}

function parseEndpoint(address) {
  if (!URL.canParse(address)) return null;
  const { hostname, port, protocol } = new URL(address);
  return {
    hostname: LOOPBACK_HOSTS.includes(hostname) ? "localhost" : hostname,
    port: port || (protocol === "https:" ? "443" : "80"),
  };
}

function isRegentAddress(address, ownAddresses) {
  const endpoint = parseEndpoint(address);
  if (!endpoint) return false;
  return (
    REGENT_PORTS.includes(endpoint.port) ||
    endpoint.hostname.split(".").some((label) => PROVIDER_KEYS.includes(label)) ||
    ownAddresses.some((own) => isDeepStrictEqual(parseEndpoint(own), endpoint))
  );
}

function recogniseConnection({ address, key, ownAddresses, ownKeys }) {
  const ownsKey = typeof key === "string" && (GENERATED_KEY.test(key) || ownKeys.includes(key));
  const ownsAddress =
    typeof address === "string" && (ownsKey || isRegentAddress(address, ownAddresses));
  return { address: ownsAddress, key: ownsKey };
}

module.exports = { readOwned, saveOwned, copyOwned, claimWritten, recogniseConnection };
