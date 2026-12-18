import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { expect, it } from "vite-plus/test";

const workflow = readFileSync(".github/workflows/release-notes.yml", "utf8");
const publish = workflow
  .split("Publish GitHub release notes")[1]
  .split("run: |\n")[1]
  .split("\n      - ")[0];

it.each([
  ["v102.12.0", false],
  ["v102.12.0-rc.1", true],
])("only prerelease tags are excluded from Latest: %s", (tag, prerelease) => {
  const stub = `gh() {
    if [[ $2 == view ]]; then return 1; fi
    printf '%s\\n' "$@"
  }`;
  const args = execFileSync("bash", ["-c", `${stub}\n${publish}`], {
    env: { TAG: tag, RUNNER_TEMP: "/tmp" },
    encoding: "utf8",
  })
    .trim()
    .split("\n");
  expect(args.slice(0, 3)).toEqual(["release", "create", tag]);
  expect(args.includes("--prerelease")).toBe(prerelease);
  expect(args.includes("--latest=false")).toBe(prerelease);
});
