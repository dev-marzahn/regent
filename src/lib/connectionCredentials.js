import { getProviderConnectionById, updateProviderConnection } from "@/lib/localDb";
import { isUnrecoverableRefreshError } from "open-sse/services/tokenRefresh.js";
import { getExecutor } from "open-sse/executors/index.js";
import { refreshCredentialsWithProxy } from "open-sse/utils/proxyScope.js";

function credentialsOf(connection) {
  return {
    accessToken: connection.accessToken,
    refreshToken: connection.refreshToken,
    idToken: connection.idToken,
    expiresAt: connection.expiresAt || connection.tokenExpiresAt,
    lastRefreshAt: connection.lastRefreshAt,
    connectionId: connection.id,
    providerSpecificData: connection.providerSpecificData,
    copilotToken: connection.providerSpecificData?.copilotToken,
    copilotTokenExpiresAt: connection.providerSpecificData?.copilotTokenExpiresAt,
  };
}

function buildRefreshUpdate(connection, refreshResult) {
  const update = { updatedAt: new Date().toISOString() };
  if (refreshResult.accessToken) update.accessToken = refreshResult.accessToken;
  if (refreshResult.refreshToken) update.refreshToken = refreshResult.refreshToken;
  if (refreshResult.idToken) update.idToken = refreshResult.idToken;
  if (refreshResult.lastRefreshAt) update.lastRefreshAt = refreshResult.lastRefreshAt;

  if (refreshResult.expiresIn) {
    update.expiresAt = new Date(Date.now() + refreshResult.expiresIn * 1000).toISOString();
    update.expiresIn = refreshResult.expiresIn;
  } else if (refreshResult.expiresAt) {
    update.expiresAt = refreshResult.expiresAt;
  }

  const providerSpecificUpdates = {
    ...refreshResult.providerSpecificData,
    ...(refreshResult.copilotToken ? { copilotToken: refreshResult.copilotToken } : {}),
    ...(refreshResult.copilotTokenExpiresAt
      ? { copilotTokenExpiresAt: refreshResult.copilotTokenExpiresAt }
      : {}),
  };
  if (Object.keys(providerSpecificUpdates).length > 0) {
    update.providerSpecificData = {
      ...connection.providerSpecificData,
      ...providerSpecificUpdates,
    };
  }
  return update;
}

export async function refreshAndUpdateCredentials(connection, force = false, proxyOptions = null) {
  const latest = connection.id ? await getProviderConnectionById(connection.id) : null;
  if (latest) connection = latest;

  const executor = getExecutor(connection.provider);
  const credentials = credentialsOf(connection);
  if (!force && !executor.needsRefresh(credentials)) return { connection, refreshed: false };

  const refreshResult = await refreshCredentialsWithProxy(
    executor,
    credentials,
    console,
    proxyOptions,
  );

  if (refreshResult && isUnrecoverableRefreshError(refreshResult)) {
    throw new Error("Refresh token invalid or reused. Please re-authorize the connection.");
  }
  if (!refreshResult) {
    if (connection.accessToken) return { connection, refreshed: false };
    throw new Error("Failed to refresh credentials. Please re-authorize the connection.");
  }

  const update = buildRefreshUpdate(connection, refreshResult);
  await updateProviderConnection(connection.id, update);

  return {
    connection: {
      ...connection,
      ...update,
      providerSpecificData: update.providerSpecificData || connection.providerSpecificData,
    },
    refreshed: true,
  };
}
