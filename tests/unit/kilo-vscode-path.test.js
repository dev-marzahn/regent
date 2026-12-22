import { describe, it, expect } from "vite-plus/test";
import vscodePaths from "../../cli/src/cli/utils/vscodePaths.js";

const { vscodeUserDir } = vscodePaths;

describe("Kilo VS Code settings path", () => {
  it.each([
    ["darwin", "/Users/u", {}, "/Users/u/Library/Application Support/Code/User"],
    [
      "win32",
      "C:/Users/u",
      { APPDATA: "C:/Users/u/AppData/Roaming" },
      "C:/Users/u/AppData/Roaming/Code/User",
    ],
    ["linux", "/home/u", {}, "/home/u/.config/Code/User"],
    ["linux", "/home/u", { XDG_CONFIG_HOME: "/xdg" }, "/xdg/Code/User"],
  ])("resolves %s user dir with env %j", (platform, home, env, expected) => {
    expect(vscodeUserDir(platform, home, env).replaceAll("\\", "/")).toBe(expected);
  });
});
