const os = require("node:os");
const path = require("node:path");

const vscodeUserDir = (platform = os.platform(), home = os.homedir(), env = process.env) => {
  if (platform === "darwin")
    return path.join(home, "Library", "Application Support", "Code", "User");
  if (platform === "win32")
    return path.join(env.APPDATA || path.join(home, "AppData", "Roaming"), "Code", "User");
  return path.join(env.XDG_CONFIG_HOME || path.join(home, ".config"), "Code", "User");
};

module.exports = { vscodeUserDir };
