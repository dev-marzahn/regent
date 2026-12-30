import { sealRequest } from "../../sealed-server/protocol.js";
import { isSealedEndpoint } from "./sealedEndpoint.js";

const HEADERS_OF_THE_PLAIN_BODY = new Set(["content-type", "content-length"]);

function headersFor(sealed, headers) {
  const kept = Object.entries(headers).filter(
    ([name]) => !HEADERS_OF_THE_PLAIN_BODY.has(name.toLowerCase()),
  );
  return { ...Object.fromEntries(kept), ...sealed.headers };
}

export function sealedFetch(fetcher, credentials) {
  if (!isSealedEndpoint(credentials)) return fetcher;
  const { encryptionPublicKey } = credentials.providerSpecificData;

  return async (url, options, ...transport) => {
    const sealed = await sealRequest(encryptionPublicKey, new TextEncoder().encode(options.body));
    const response = await fetcher(
      url,
      { ...options, headers: headersFor(sealed, options.headers), body: sealed.body },
      ...transport,
    );
    return sealed.openResponse(response);
  };
}
