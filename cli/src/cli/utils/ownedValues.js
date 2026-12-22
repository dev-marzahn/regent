const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");
const { isDeepStrictEqual } = require("node:util");
const { homeDataDir } = require("./appDir");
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

const recordDirs = (dataDir) => [
  ...new Set([homeDataDir(), dataDir].map((dir) => path.resolve(dir))),
];

const isEntry = (entry) =>
  isObject(entry) && typeof entry.salt === "string" && isObject(entry.fingerprints);

function readNewestEntry(dataDir, file) {
  const entries = recordDirs(dataDir)
    .map((dir) => readRecord(dir)[path.resolve(file)])
    .filter(isEntry)
    .sort((a, b) => (b.savedAt ?? 0) - (a.savedAt ?? 0));
  return entries[0] ?? null;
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
    fs.writeFileSync(recordPath(dataDir), text, { mode: OWNER_ONLY });
  }
}

function replaceEntry(dir, file, entry) {
  const { [path.resolve(file)]: previous, ...others } = readRecord(dir);
  if (entry) writeRecord(dir, { ...others, [path.resolve(file)]: entry });
  else if (previous) writeRecord(dir, others);
}

function updateRecord(dataDir, file, entry) {
  const stamped = entry && { ...entry, savedAt: Date.now() };
  for (const dir of recordDirs(dataDir)) {
    try {
      replaceEntry(dir, file, stamped);
    } catch (error) {
      console.warn(`Could not record in ${dir} which tool settings are Regent's (${error.code})`);
    }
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
  const entry = readNewestEntry(dataDir, file);
  if (!entry) return null;
  return pickValues(
    values,
    (slot, value) =>
      Object.hasOwn(entry.fingerprints, slot) &&
      entry.fingerprints[slot] === fingerprint(entry.salt, value),
  );
}

function readSetupRecord(dataDir, file, { address, key, files = [file] }) {
  const entries = files.map((setupFile) => readNewestEntry(dataDir, setupFile)).filter(Boolean);
  const isRecorded = (value) =>
    value !== undefined &&
    entries.some(({ salt, fingerprints }) =>
      Object.values(fingerprints).includes(fingerprint(salt, value)),
    );
  const hasAddress = isRecorded(address);
  const hasKey = isRecorded(key);
  return { hasAddress, hasKey, isStale: !hasAddress && !hasKey };
}

function decideOwned({ dataDir, file, values, connection, recognised }) {
  const recorded = readOwned(dataDir, file, values);
  if (!recorded) return recognised;
  const { setup } = connection;
  if (!setup) return recorded;
  const setupRecord = readSetupRecord(dataDir, file, setup);
  if (setupRecord.isStale) return { ...recognised, ...recorded };
  const isRegentsPair =
    (setupRecord.hasAddress || connection.isOwnAddress) && (setupRecord.hasKey || connection.key);
  if (!isRegentsPair) return recorded;
  const pairValues = [setup.address, setup.key].filter(Boolean);
  const pair = pickValues(values, (_slot, value) => pairValues.includes(value));
  return { ...pair, ...recorded };
}

const readReplaced = (dataDir, file) => readNewestEntry(dataDir, file)?.replaced ?? {};

function saveOwned(dataDir, file, owned, replaced = {}) {
  const slots = Object.entries(owned);
  if (slots.length === 0) return updateRecord(dataDir, file, null);
  const salt = crypto.randomBytes(16).toString("hex");
  const fingerprints = Object.fromEntries(
    slots.map(([slot, value]) => [slot, fingerprint(salt, value)]),
  );
  updateRecord(dataDir, file, { salt, fingerprints, replaced });
}

function copyOwned(dataDir, fromFile, toFile) {
  updateRecord(dataDir, toFile, readNewestEntry(dataDir, fromFile));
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
  const isOwnAddress = typeof address === "string" && isRegentAddress(address, ownAddresses);
  const ownsAddress = isOwnAddress || (typeof address === "string" && ownsKey);
  return { address: ownsAddress, key: ownsKey, isOwnAddress };
}

module.exports = {
  pickValues,
  readOwned,
  readReplaced,
  readSetupRecord,
  decideOwned,
  saveOwned,
  copyOwned,
  claimWritten,
  recogniseConnection,
};
