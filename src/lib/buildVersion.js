import { parseVersion } from "./updates/version.js";

export function resolveBuildInfo(appVersion, packageVersion) {
  const parsedApp = parseVersion(appVersion);
  if (parsedApp) {
    const version = parsedApp.build ? `${parsedApp.raw}+${parsedApp.build}` : parsedApp.raw;
    return { version, buildKind: parsedApp.build ? "canary" : "stable" };
  }
  const parsedPkg = parseVersion(packageVersion);
  return { version: parsedPkg ? parsedPkg.raw : packageVersion, buildKind: "stable" };
}
