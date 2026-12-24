import { readFileSync } from "node:fs";
import { parseYAML } from "confbox";
import { expect, it } from "vite-plus/test";
import pkg from "../../package.json" with { type: "json" };

function workflowFile(name) {
  return parseYAML(readFileSync(`.github/workflows/${name}.yml`, "utf8"));
}

const { jobs: canary, concurrency: canaryLine } = workflowFile("canary");
const { jobs: nightly, concurrency: nightlyLine } = workflowFile("nightly");
const { concurrency: releaseLine } = workflowFile("release");

it("a running canary, nightly or release finishes, and only the newest of its kind waits", () => {
  const lines = [canaryLine, nightlyLine, releaseLine];
  for (const line of lines) {
    expect(line.queue ?? "single").toBe("single");
    expect(line["cancel-in-progress"] ?? false).toBe(false);
  }
  expect(new Set(lines.map(({ group }) => group)).size).toBe(lines.length);
});

it.each([
  ["canary", canary],
  ["nightly", nightly],
])("the %s image names the 9router version that package.json is forked from", (_channel, jobs) => {
  const [regent] = JSON.parse(jobs.images.with.images);
  expect(regent["build-args"].FORKED_FROM_VERSION).toBe(pkg.forkedFrom.version);
});
