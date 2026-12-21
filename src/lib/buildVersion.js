import { parseVersion } from "./updates/version.js";

function prereleaseKind(channel) {
  return channel === "nightly" ? "nightly" : "canary";
}

export function resolveBuildInfo(appVersion, packageVersion, channel) {
  const parsedApp = parseVersion(appVersion);
  if (parsedApp) {
    const version = parsedApp.build ? `${parsedApp.raw}+${parsedApp.build}` : parsedApp.raw;
    return { version, buildKind: parsedApp.build ? prereleaseKind(channel) : "stable" };
  }
  const parsedPkg = parseVersion(packageVersion);
  return { version: parsedPkg ? parsedPkg.raw : packageVersion, buildKind: "stable" };
}
