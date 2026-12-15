import { availableParallelism } from "node:os";
import { join } from "node:path";

const tsgoHasNoCompilerApi = { tsconfigFile: "" };
const reportDir = process.env.MUTATION_REPORT_DIR || "reports/mutation";

const config = {
  testRunner: "vitest",
  vitest: {
    configFile: "vite.config.ts",
    related: true,
    pool: "forks",
  },
  coverageAnalysis: "perTest",
  ignoreStatic: true,
  incremental: true,
  incrementalFile: join(reportDir, "stryker-incremental.json"),
  reporters: ["json", "progress"],
  jsonReporter: {
    fileName: join(reportDir, "mutation.json"),
  },
  ...tsgoHasNoCompilerApi,
  concurrency: Math.max(1, Math.min(4, Math.floor(availableParallelism() / 2))),
};

export default config;
