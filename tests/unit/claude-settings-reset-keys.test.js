import { describe, it, expect } from "vite-plus/test";
import fs from "fs";
import path from "path";
import claudeEnv from "../../cli/src/cli/utils/claudeEnv.js";

const { REGENT_ENV_KEYS } = claudeEnv;

const read = (rel) => fs.readFileSync(path.join(import.meta.dirname, "../..", rel), "utf-8");

describe("Claude Code reset", () => {
  it("recognises every env key the connect panel or tool catalog can write", () => {
    const sources =
      read("src/app/(dashboard)/dashboard/cli-tools/connect/specs.ts") +
      read("src/shared/constants/cliTools.js");
    const written = new Set(
      sources.match(/\b(?:ANTHROPIC_[A-Z_]+|CLAUDE_CODE_AUTO_COMPACT_WINDOW|API_TIMEOUT_MS)\b/g),
    );
    expect([...written].filter((k) => !REGENT_ENV_KEYS.includes(k))).toEqual([]);
    expect(REGENT_ENV_KEYS).toContain("ANTHROPIC_DEFAULT_FABLE_MODEL");
    expect(REGENT_ENV_KEYS).toContain("ANTHROPIC_MODEL");
  });
});
