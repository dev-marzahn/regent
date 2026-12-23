import { describe, it, expect } from "vite-plus/test";
import claudeEnv from "../../cli/src/cli/utils/claudeEnv.js";
import { sourceOf } from "./helpers/sourceFiles.js";

const { REGENT_ENV_KEYS } = claudeEnv;

describe("Claude Code reset", () => {
  it("recognises every env key the connect panel or tool catalog can write", () => {
    const sources =
      sourceOf(
        import.meta.glob("../../src/app/*/dashboard/cli-tools/connect/specs.ts", { query: "?raw" }),
      ) + sourceOf(import.meta.glob("../../src/shared/constants/cliTools.js", { query: "?raw" }));
    const written = new Set(
      sources.match(/\b(?:ANTHROPIC_[A-Z_]+|CLAUDE_CODE_AUTO_COMPACT_WINDOW|API_TIMEOUT_MS)\b/g),
    );
    expect([...written].filter((k) => !REGENT_ENV_KEYS.includes(k))).toEqual([]);
    expect(REGENT_ENV_KEYS).toContain("ANTHROPIC_DEFAULT_FABLE_MODEL");
    expect(REGENT_ENV_KEYS).toContain("ANTHROPIC_MODEL");
  });
});
