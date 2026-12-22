import { assertPublicUrl } from "../../../src/shared/utils/ssrfGuard.js";

function assertPublicHttpUrl(url) {
  if (!URL.canParse(url)) throw new Error(`Invalid baseUrl: ${url}`);
  const { protocol } = new URL(url);
  if (protocol !== "http:" && protocol !== "https:") {
    throw new Error(`Invalid baseUrl protocol: ${protocol}`);
  }
  assertPublicUrl(url);
}

export function resolveBaseUrl(config, { providerOptions, providerSpecificData }) {
  if (providerOptions?.baseUrl !== undefined) {
    throw new Error(
      "provider_options.baseUrl is not allowed; the base URL is set on the connection",
    );
  }
  const configured = providerSpecificData?.baseUrl;
  const connectionUrl = typeof configured === "string" ? configured.trim() : "";
  if (connectionUrl) assertPublicHttpUrl(connectionUrl);
  return (connectionUrl || config.baseUrl).replace(/\/+$/, "");
}
