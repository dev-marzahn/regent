import { getApiKeys, getSettings } from "@/lib/db/index.js";
import { getDataDir } from "@/lib/dataDir.js";
import ownedValues from "../../../../cli/src/cli/utils/ownedValues.js";

export const { claimWritten, recogniseConnection } = ownedValues;

export const readOwned = (file, values) => ownedValues.readOwned(getDataDir(), file, values);
export const readReplaced = (file) => ownedValues.readReplaced(getDataDir(), file);
export const readSetupRecord = (file, setup) =>
  ownedValues.readSetupRecord(getDataDir(), file, setup);
export const saveOwned = (file, owned, replaced) =>
  ownedValues.saveOwned(getDataDir(), file, owned, replaced);
export const copyOwned = (fromFile, toFile) =>
  ownedValues.copyOwned(getDataDir(), fromFile, toFile);

function dashboardOrigin({ headers, url }) {
  const { protocol, host } = new URL(url);
  const publicProtocol = headers.get("x-forwarded-proto") ?? protocol.replace(":", "");
  const publicHost = headers.get("x-forwarded-host") ?? headers.get("host") ?? host;
  return headers.get("origin") ?? `${publicProtocol}://${publicHost}`;
}

export async function readServerIdentity(request) {
  const [apiKeys, settings] = await Promise.all([
    getApiKeys().catch(() => []),
    getSettings().catch(() => ({})),
  ]);
  const { PORT, BASE_URL, NEXT_PUBLIC_BASE_URL } = process.env;
  return {
    ownKeys: apiKeys.map((apiKey) => apiKey.key),
    ownAddresses: [
      PORT && `http://localhost:${PORT}`,
      BASE_URL,
      NEXT_PUBLIC_BASE_URL,
      settings.tunnelUrl,
      settings.tailscaleUrl,
      request && dashboardOrigin(request),
    ].filter(Boolean),
  };
}
