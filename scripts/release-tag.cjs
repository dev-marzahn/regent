const { execFileSync } = require("node:child_process");
const path = require("node:path");

const RELEASE_TAG = /^v([1-9]\d{2,}\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*))$/;
const GIT_TIMEOUT_MS = 10_000;

function tagsInHistory(checkoutDir) {
  const gitDir = path.join(checkoutDir, ".git");
  try {
    return execFileSync(
      "git",
      [
        `--git-dir=${gitDir}`,
        "for-each-ref",
        "--merged=HEAD",
        "--sort=-v:refname",
        "--format=%(refname:strip=2)",
        "refs/tags/v*",
      ],
      { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], timeout: GIT_TIMEOUT_MS },
    ).split("\n");
  } catch {
    return [];
  }
}

function newestReleaseVersion(checkoutDir) {
  const releaseTag = tagsInHistory(checkoutDir).find((tag) => RELEASE_TAG.test(tag));
  return releaseTag ? releaseTag.slice(1) : null;
}

module.exports = { newestReleaseVersion };
