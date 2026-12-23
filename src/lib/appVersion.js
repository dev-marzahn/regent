import pkg from "../../package.json" with { type: "json" };
import { resolveBuildInfo } from "./buildVersion.js";

const PLAIN_VERSION = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;

function getReleaseVersion() {
  const value = process.env.REGENT_RELEASE_VERSION ?? "";
  return PLAIN_VERSION.test(value) ? value : null;
}

export function getAppVersion() {
  return getReleaseVersion() ?? pkg.version;
}

export function getBuildInfo() {
  return resolveBuildInfo(
    getReleaseVersion() ?? process.env.APP_VERSION,
    pkg.version,
    process.env.REGENT_CHANNEL,
  );
}
