import { machineIdSync } from 'node-machine-id';
import path from 'node:path';
import crypto from 'node:crypto';
import { DATA_DIR } from '@/lib/dataDir';
import { loadOrCreateSecretFile } from '@/lib/secretFile';

const AUTH_DIR = path.join(DATA_DIR, 'auth');
const CLI_AUTH_SALT = '9r-cli-auth';
let cachedRawId = null;
let cachedCliSecret = null;

// Persist raw machine ID to file → guarantees CLI/server/middleware see same value
// even when machineIdSync fails or returns inconsistent values across runtimes.
function loadRawMachineId() {
  cachedRawId ??= loadOrCreateSecretFile('machine-id', { dir: DATA_DIR, generate: generateMachineId });
  return cachedRawId;
}

function generateMachineId() {
  try {
    return machineIdSync();
  } catch {
    return crypto.randomUUID();
  }
}

// Random secret persisted on first run → unpredictable CLI token even when machineId leaks.
function loadCliSecret() {
  cachedCliSecret ??= loadOrCreateSecretFile('cli-secret', { dir: AUTH_DIR });
  return cachedCliSecret;
}

export async function getConsistentMachineId(salt = null) {
  const saltValue = salt || process.env.MACHINE_ID_SALT || 'endpoint-proxy-salt';
  const raw = loadRawMachineId();
  const extra = saltValue === CLI_AUTH_SALT ? loadCliSecret() : '';
  return crypto.createHash('sha256').update(raw + saltValue + extra).digest('hex').substring(0, 16);
}

export async function getRawMachineId() {
  return loadRawMachineId();
}

/**
 * Check if we're running in browser or server environment
 * @returns {boolean} True if in browser, false if in server
 */
export function isBrowser() {
  return typeof window !== 'undefined';
}
