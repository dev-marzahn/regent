import { spawnSync } from "node:child_process";
import { refuse, SET_UP_LIBRARY } from "./refuse.mjs";

const repository = process.env.GITHUB_REPOSITORY;

const { status, stdout, stderr } = spawnSync("gh", ["api", `repos/${repository}/pages`], {
  encoding: "utf8",
});

if (status !== 0) {
  refuse(
    stderr.includes("HTTP 404")
      ? `GitHub Pages is off for ${repository}, so the library has no address. ${SET_UP_LIBRARY}`
      : `GitHub didn't say whether Pages is on for ${repository}: ${stderr}`,
  );
}

const { build_type: buildType, source } = JSON.parse(stdout);
if (buildType !== "legacy" || source.branch !== "gh-pages" || source.path !== "/") {
  refuse(
    `GitHub Pages for ${repository} doesn't deploy from the folder / of the branch gh-pages. ${SET_UP_LIBRARY}`,
  );
}
