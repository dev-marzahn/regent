import { resolveBuildInfo } from "./buildVersion.js";
import { parseVersion } from "./updates/version.js";

const FIRST_REGENT_RELEASE = "100.0.0";

export function getBuildInfo() {
  return resolveBuildInfo(
    process.env.APP_VERSION,
    process.env.REGENT_CHECKOUT_VERSION,
    process.env.APP_CHANNEL,
  );
}

export function getAppVersion() {
  const release = parseVersion(getBuildInfo().version);
  return release && `${release.major}.${release.minor}.${release.patch}`;
}

export function getClientVersion() {
  return getAppVersion() ?? FIRST_REGENT_RELEASE;
}
