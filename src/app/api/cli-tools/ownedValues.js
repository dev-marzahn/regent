import { getApiKeys, getSettings } from "@/lib/db/index.js";
import { getDataDir } from "@/lib/dataDir.js";
import ownedValues from "../../../../cli/src/cli/utils/ownedValues.js";

export const { claimWritten, recogniseConnection } = ownedValues;

export const readOwned = (file, values) => ownedValues.readOwned(getDataDir(), file, values);
export const saveOwned = (file, owned) => ownedValues.saveOwned(getDataDir(), file, owned);
export const copyOwned = (fromFile, toFile) =>
  ownedValues.copyOwned(getDataDir(), fromFile, toFile);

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
      request.headers.get("origin"),
    ].filter(Boolean),
  };
}
