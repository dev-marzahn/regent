const fs = require("fs");
const path = require("path");
const { APP_NAME } = require("./appDir");

const BUNDLED_APP_DIR = path.resolve(__dirname, "../../../app");
const VERSION_FILE = "release-version.txt";

function writeBundledVersion(appDir, version) {
  if (version) fs.writeFileSync(path.join(appDir, VERSION_FILE), version);
}

function readBundledVersion(appDir = BUNDLED_APP_DIR) {
  try {
    return fs.readFileSync(path.join(appDir, VERSION_FILE), "utf8");
  } catch {
    return null;
  }
}

function describeVersion(version) {
  if (!version) {
    return {
      printed: "development build",
      short: "development build",
      withName: `${APP_NAME} (development build)`,
    };
  }
  return { printed: version, short: `v${version}`, withName: `${APP_NAME} v${version}` };
}

module.exports = { describeVersion, readBundledVersion, writeBundledVersion };
