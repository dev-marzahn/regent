import crypto from "crypto";
import { createProviderConnection, getProviderConnectionById, updateProviderConnection } from "@/models";

export const RECONNECT_NOT_FOUND = "RECONNECT_NOT_FOUND";

const RECONNECT_KEPT_FIELDS = new Set(["name", "priority", "isActive"]);

export async function saveOAuthConnection(provider, data, reconnectConnectionId) {
  if (!reconnectConnectionId) return createProviderConnection(data);
  const existing = await getProviderConnectionById(String(reconnectConnectionId));
  if (!existing || existing.provider !== provider || existing.authType !== data.authType) {
    const err = new Error("Connection to reconnect not found for this provider");
    err.code = RECONNECT_NOT_FOUND;
    throw err;
  }
  const { providerSpecificData, expiresAt, ...tokenFields } = data;
  const fresh = Object.fromEntries(
    Object.entries(tokenFields).filter(([key, v]) => v != null && !RECONNECT_KEPT_FIELDS.has(key)),
  );
  return updateProviderConnection(existing.id, {
    ...fresh,
    expiresAt,
    providerSpecificData: {
      ...existing.providerSpecificData,
      ...providerSpecificData,
      reconnectEpoch: crypto.randomUUID(),
    },
  });
}
