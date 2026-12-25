import { parseVersion } from "./updates/version.js";

function prereleaseKind(channel) {
  return channel === "nightly" ? "nightly" : "canary";
}

export function resolveBuildInfo(imageVersion, checkoutVersion, channel) {
  const parsed = parseVersion(imageVersion) ?? parseVersion(checkoutVersion);
  if (!parsed) return { version: null, buildKind: "development" };
  if (!parsed.build) return { version: parsed.raw, buildKind: "stable" };
  return { version: `${parsed.raw}+${parsed.build}`, buildKind: prereleaseKind(channel) };
}
