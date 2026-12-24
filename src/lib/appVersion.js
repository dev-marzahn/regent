import pkg from "../../package.json" with { type: "json" };
import { resolveBuildInfo } from "./buildVersion.js";

const PLAIN_VERSION = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;

function getReleaseVersion() {
  const { APP_CHANNEL, APP_VERSION = "" } = process.env;
  return APP_CHANNEL === "release" && PLAIN_VERSION.test(APP_VERSION) ? APP_VERSION : null;
}

export function getAppVersion() {
  return getReleaseVersion() ?? pkg.version;
}

export function getBuildInfo() {
  return resolveBuildInfo(process.env.APP_VERSION, pkg.version, process.env.APP_CHANNEL);
}
