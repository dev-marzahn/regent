import { isSealedEndpoint } from "open-sse/utils/sealedEndpoint.js";
import { getAdapter } from "../driver.js";
import { parseJson } from "../helpers/jsonCol.js";

const NAMES_A_PUBLIC_KEY = '%"encryptionPublicKey"%';

function holdsPublicKey({ data }) {
  const stored = parseJson(data, {});
  return Boolean(stored.encryptionPublicKey) || isSealedEndpoint(stored);
}

export async function getEncryptedProviderIds() {
  const db = await getAdapter();
  const rows = db.all(
    `SELECT id AS provider, data FROM providerNodes WHERE data LIKE ?
     UNION ALL
     SELECT provider, data FROM providerConnections WHERE data LIKE ?`,
    [NAMES_A_PUBLIC_KEY, NAMES_A_PUBLIC_KEY],
  );
  return new Set(rows.filter(holdsPublicKey).map(({ provider }) => provider));
}
