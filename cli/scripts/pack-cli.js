#!/usr/bin/env node

const { execSync } = require("child_process");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { newestReleaseVersion } = require("../../scripts/release-tag.cjs");
const { readBundledVersion } = require("../src/cli/utils/launcherVersion");

const cliDir = path.resolve(__dirname, "..");
const repoDir = path.resolve(cliDir, "..");
const DEVELOPMENT_PACKAGE_VERSION = "0.0.0-development";

function stagePackage(sourceDir, stageDir, version) {
  const manifest = JSON.parse(fs.readFileSync(path.join(sourceDir, "package.json"), "utf8"));
  for (const name of [".npmignore", ...manifest.files]) {
    fs.cpSync(path.join(sourceDir, name), path.join(stageDir, name), {
      recursive: true,
      verbatimSymlinks: true,
      mode: fs.constants.COPYFILE_FICLONE,
    });
  }
  fs.writeFileSync(
    path.join(stageDir, "package.json"),
    `${JSON.stringify({ ...manifest, version }, null, 2)}\n`,
  );
}

function runOnStagedPackage(sourceDir, version, npmCommandFor) {
  const stageDir = fs.mkdtempSync(path.join(os.tmpdir(), "regent-cli-package-"));
  try {
    stagePackage(sourceDir, stageDir, version);
    execSync(npmCommandFor(stageDir), { stdio: "inherit", cwd: sourceDir });
  } finally {
    fs.rmSync(stageDir, { recursive: true, force: true });
  }
}

function packCli(sourceDir, destination) {
  runOnStagedPackage(
    sourceDir,
    readBundledVersion(path.join(sourceDir, "app")) ?? DEVELOPMENT_PACKAGE_VERSION,
    (stageDir) => `npm pack "${stageDir}" --pack-destination "${destination}"`,
  );
}

function buildAndPublishCli(checkoutDir) {
  const sourceDir = path.join(checkoutDir, "cli");
  const version = newestReleaseVersion(checkoutDir);
  if (!version) {
    throw new Error(
      "Cannot publish: this checkout has no release tag in its history. Fetch the tags with `git fetch --tags`.",
    );
  }
  execSync("npm run build", { stdio: "inherit", cwd: sourceDir });
  runOnStagedPackage(sourceDir, version, (stageDir) => `npm publish "${stageDir}"`);
}

module.exports = { buildAndPublishCli, packCli };

if (require.main === module) {
  const command = process.argv[2];
  if (command === "pack") packCli(cliDir, repoDir);
  else if (command === "publish") buildAndPublishCli(repoDir);
  else throw new Error("Usage: pack-cli.js pack|publish");
}
