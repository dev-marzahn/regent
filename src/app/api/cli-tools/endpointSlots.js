import { recogniseSetup, trackSlots } from "./ownedSlots.js";

const valueAt = (config, path) => path.reduce((part, field) => part?.[field], config);

function withDashboardOrigin({ headers, url }) {
  if (headers.has("origin")) return { headers };
  const { protocol, host } = new URL(url);
  const publicProtocol = headers.get("x-forwarded-proto") ?? protocol.replace(":", "");
  const publicHost = headers.get("x-forwarded-host") ?? headers.get("host") ?? host;
  const headersWithOrigin = new Headers(headers);
  headersWithOrigin.set("origin", `${publicProtocol}://${publicHost}`);
  return { headers: headersWithOrigin };
}

export async function trackEndpoint({ file, config, paths, selectionSlots = [] }, request) {
  const connection = await recogniseSetup(
    { address: valueAt(config, paths.address), key: valueAt(config, paths.key) },
    withDashboardOrigin(request),
  );
  const endpointSlots = [
    { path: paths.address, goesWith: "address" },
    { path: paths.key, goesWith: "key" },
    { path: paths.model, goesWith: "address" },
  ];
  const endpoint = trackSlots({ file, config, slots: endpointSlots, connection });
  const selection = trackSlots({ file, config, slots: selectionSlots, connection });
  return {
    claimWritten: () => ({ ...endpoint.claimWritten(), ...selection.claimWritten() }),
    removeOwned: () => {
      const removed = endpoint.removeOwned();
      const keepsOwnAddress = valueAt(config, paths.address) !== undefined;
      return keepsOwnAddress ? removed : [...removed, ...selection.removeOwned()];
    },
  };
}

export async function wouldDisconnectRemove(endpoint, request) {
  const config = structuredClone(endpoint.config);
  const tracked = await trackEndpoint({ ...endpoint, config }, request);
  return tracked.removeOwned().length > 0;
}
