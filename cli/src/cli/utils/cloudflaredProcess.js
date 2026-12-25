const { execFileSync } = require("child_process");
const fs = require("fs");
const path = require("path");
const { forceKillPid, isPidAlive, lookupExePath, parsePid } = require("./launcherProcess");

const WINDOWS_LOOKUP_TIMEOUT_MS = 3000;

function lookupWindowsExePath(pid, timeout) {
  const query = [
    "[Console]::OutputEncoding = [Text.Encoding]::UTF8",
    `$found = Get-Process -Id ${pid} -ErrorAction Stop`,
    "if ($found.Path) { $found.Path } else { $found.Name + '.exe' }",
  ].join("; ");
  return execFileSync("powershell", ["-NoProfile", "-NonInteractive", "-Command", query], {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "ignore"],
    windowsHide: true,
    killSignal: "SIGKILL",
    timeout,
  }).trim();
}

function canonicalPath(file) {
  try {
    return fs.realpathSync.native(file);
  } catch (error) {
    if (!["ENOENT", "EACCES"].includes(error.code)) throw error;
    return path.join(canonicalPath(path.dirname(file)), path.basename(file));
  }
}

function identifyCloudflared(
  pid,
  dataDir,
  { platform = process.platform, timeoutMs = WINDOWS_LOOKUP_TIMEOUT_MS } = {},
) {
  if (!isPidAlive(pid)) return "not-cloudflared";
  const isWindows = platform === "win32";
  const binaryName = isWindows ? "cloudflared.exe" : "cloudflared";
  try {
    const running = isWindows ? lookupWindowsExePath(pid, timeoutMs) : lookupExePath(pid);
    const isPathHidden = isWindows && running === binaryName;
    if (isPathHidden) return "unknown";
    const installed = canonicalPath(path.join(dataDir, "bin", binaryName));
    return path.isAbsolute(running) && canonicalPath(running) === installed
      ? "cloudflared"
      : "not-cloudflared";
  } catch {
    return isPidAlive(pid) ? "unknown" : "not-cloudflared";
  }
}

function killLeftoverCloudflared(dataDir) {
  const pidFile = path.join(dataDir, "tunnel", "cloudflared.pid");
  if (!fs.existsSync(pidFile)) return;
  const pid = parsePid(fs.readFileSync(pidFile, "utf8"));
  if (identifyCloudflared(pid, dataDir) !== "cloudflared") return;
  forceKillPid(pid, { tree: true });
  fs.unlinkSync(pidFile);
}

module.exports = { identifyCloudflared, killLeftoverCloudflared };
