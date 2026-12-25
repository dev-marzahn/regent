const crypto = require("node:crypto");
const fs = require("node:fs");
const http = require("node:http");
const path = require("node:path");
const { text } = require("node:stream/consumers");
const { pipeline } = require("node:stream/promises");
const { DISPLAY_NAME } = require("../utils/brand");
const { CLI_TOKEN_HEADER, ensureCliToken, resolveDataDir } = require("../utils/cliToken");

const LOOPBACK_HOST = "127.0.0.1";
const DEFAULT_PORT = 20128;
const CONNECTION_LOST_CODES = new Set(["ECONNRESET", "EPIPE", "ERR_STREAM_PREMATURE_CLOSE"]);
const INTERRUPT_SIGNALS = ["SIGINT", "SIGTERM", "SIGHUP"];
const BACKUP_API_PATH = "/api/settings/backup";
const FALLBACK_FILENAME = "regent-backup.tar.gz";

const BACKUP_HELP = `
Usage: regent backup [file] [options]

Download a full backup archive (.tar.gz) from the running local ${DISPLAY_NAME} instance.
Includes the database and credentials key.

Options:
  -p, --port <port>   Local gateway port (default: ${DEFAULT_PORT})
  -h, --help          Show this help
`;

const RESTORE_HELP = `
Usage: regent restore <file> [options]

Restore a full backup archive (.tar.gz) into the running local ${DISPLAY_NAME} instance.
Replaces the database and credentials key.

Options:
  -p, --port <port>   Local gateway port (default: ${DEFAULT_PORT})
  -h, --help          Show this help
`;

function parsePort(raw, fallback) {
  if (raw === undefined || raw === null || raw === "") return fallback;
  const parsed = Number.parseInt(String(raw), 10);
  if (!Number.isInteger(parsed) || parsed < 1 || parsed > 65535) {
    throw new Error(`Invalid port: ${raw}`);
  }
  return parsed;
}

function parseArgs(argv) {
  const opts = {
    port: parsePort(process.env.PORT, DEFAULT_PORT),
    file: null,
    help: false,
  };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    const next = () => {
      const value = argv[++i];
      if (value === undefined) throw new Error(`Missing value for ${arg}`);
      return value;
    };
    if (arg === "-p" || arg === "--port") {
      opts.port = parsePort(next());
    } else if (arg === "-h" || arg === "--help") {
      opts.help = true;
    } else if (arg.startsWith("-")) {
      throw new Error(`Unknown option: ${arg}`);
    } else if (!opts.file) {
      opts.file = arg;
    } else {
      throw new Error(`Unexpected argument: ${arg}`);
    }
  }
  return opts;
}

function sanitizeMessage(text, token) {
  let out = String(text ?? "")
    .replace(/Bearer\s+[A-Za-z0-9._~+/=-]{8,}/gi, "Bearer [redacted]")
    .replace(/\bsk-[A-Za-z0-9._-]{8,}\b/g, "[redacted]");
  if (token) out = out.split(token).join("[redacted]");
  return out;
}

function extractErrorMessage(status, reply, token) {
  if (status === 401) {
    return `Authentication failed (HTTP 401). Make sure DATA_DIR matches the running ${DISPLAY_NAME} instance.`;
  }
  try {
    const parsed = JSON.parse(reply);
    if (typeof parsed?.error === "string" && parsed.error.trim()) {
      return sanitizeMessage(parsed.error.trim(), token);
    }
  } catch {}
  return `HTTP ${status}`;
}

function filenameFromHeader(contentDisposition) {
  const match = /filename="([^"]+)"/i.exec(String(contentDisposition || ""));
  return match?.[1] ? path.basename(match[1]) : FALLBACK_FILENAME;
}

function formatBytes(bytes) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

async function saveOwnerOnly(download, targetPath) {
  const resolved = path.resolve(targetPath);
  const tmpPath = `${resolved}.${process.pid}.${crypto.randomBytes(4).toString("hex")}.tmp`;
  const file = fs.createWriteStream(tmpPath, { flags: "wx", mode: 0o600 });
  const interruption = new AbortController();
  const interrupt = () => interruption.abort(new Error("Interrupted. No backup was saved."));
  for (const signal of INTERRUPT_SIGNALS) process.on(signal, interrupt);
  try {
    await pipeline(download, file, { signal: interruption.signal });
    fs.renameSync(tmpPath, resolved);
    return file.bytesWritten;
  } catch (err) {
    fs.rmSync(tmpPath, { force: true });
    interruption.signal.throwIfAborted();
    throw err;
  } finally {
    for (const signal of INTERRUPT_SIGNALS) process.off(signal, interrupt);
  }
}

function describeError(err, { port, isRestore }) {
  if (err.code === "ECONNREFUSED") {
    return `Could not connect to ${DISPLAY_NAME} at http://${LOOPBACK_HOST}:${port}. Make sure the server is running.`;
  }
  if (CONNECTION_LOST_CODES.has(err.code)) {
    return isRestore
      ? "The connection to the server was lost. The restore outcome is unknown; check the dashboard before retrying."
      : "The connection to the server was lost. No backup was saved.";
  }
  return err.message;
}

async function sendArchive(archive, req) {
  const file = fs.createReadStream(archive.path, { end: archive.size - 1 });
  await pipeline(file, req);
  if (file.bytesRead < archive.size) {
    req.destroy(new Error("The backup file changed while it was being sent."));
  }
}

function requestBackupApi({ port, token, method, archive }) {
  return new Promise((resolve, reject) => {
    const headers = { [CLI_TOKEN_HEADER]: token };
    if (archive) {
      headers["Content-Type"] = "application/gzip";
      headers["Content-Length"] = archive.size;
    }
    const req = http.request(
      { hostname: LOOPBACK_HOST, port, path: BACKUP_API_PATH, method, headers },
      resolve,
    );
    req.on("error", reject);
    if (archive) {
      sendArchive(archive, req).catch(reject);
    } else {
      req.end();
    }
  });
}

function findArchive(filePath) {
  let stat;
  try {
    stat = fs.statSync(filePath);
  } catch {
    throw new Error(`Backup file not found: ${filePath}`);
  }
  if (!stat.isFile()) {
    throw new Error(`Not a file: ${filePath}`);
  }
  if (stat.size === 0) {
    throw new Error(`Backup file is empty: ${filePath}`);
  }
  return { path: filePath, size: stat.size };
}

async function run(command, argv = []) {
  const isRestore = command === "restore";
  const helpText = isRestore ? RESTORE_HELP : BACKUP_HELP;

  let opts;
  try {
    opts = parseArgs(argv);
  } catch (err) {
    console.error(`❌ ${err.message}`);
    console.log(helpText);
    return 1;
  }

  if (opts.help) {
    console.log(helpText);
    return 0;
  }

  if (isRestore && !opts.file) {
    console.error("❌ Backup file path is required");
    console.log(helpText);
    return 1;
  }

  let token = "";
  try {
    const dataDir = resolveDataDir();
    if (!fs.existsSync(dataDir)) {
      throw new Error(
        `Could not read local CLI credentials. Make sure ${DISPLAY_NAME} is running with the same DATA_DIR.`,
      );
    }
    token = ensureCliToken(dataDir);

    if (isRestore) {
      const archive = findArchive(opts.file);
      const res = await requestBackupApi({ port: opts.port, token, method: "POST", archive });
      const reply = await text(res);
      if (res.statusCode !== 200) {
        console.error(`❌ Restore failed: ${extractErrorMessage(res.statusCode, reply, token)}`);
        return 1;
      }
      console.log(`✅ Backup restored from ${opts.file}`);
      return 0;
    }

    const res = await requestBackupApi({ port: opts.port, token, method: "GET" });
    if (res.statusCode !== 200) {
      const reply = await text(res);
      console.error(`❌ Backup failed: ${extractErrorMessage(res.statusCode, reply, token)}`);
      return 1;
    }
    const outputPath = opts.file || filenameFromHeader(res.headers["content-disposition"]);
    const size = await saveOwnerOnly(res, outputPath);
    console.log(`✅ Backup saved to ${outputPath} (${formatBytes(size)})`);
    return 0;
  } catch (err) {
    console.error(
      `❌ ${sanitizeMessage(describeError(err, { port: opts.port, isRestore }), token)}`,
    );
    return 1;
  }
}

module.exports = { run, parseArgs };
