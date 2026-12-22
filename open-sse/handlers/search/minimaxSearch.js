import { resolveBaseUrl } from "./baseUrl.js";

const HTTP_STATUS_BY_MINIMAX_CODE = new Map([
  [1002, 429],
  [1004, 401],
  [1008, 402],
  [2049, 401],
  [2053, 402],
  [2056, 429],
  [2057, 403],
  [2062, 429],
  [2067, 429],
]);

export class SearchRefusedError extends Error {
  constructor(message, status) {
    super(message);
    this.name = "SearchRefusedError";
    this.status = status;
  }
}

export function buildMinimaxRequest(config, params) {
  return {
    url: resolveBaseUrl(config, params),
    init: {
      method: config.method,
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${params.token}` },
      body: JSON.stringify({ q: params.query }),
    },
  };
}

export function readMinimaxPages(data) {
  const { status_code: code = 0, status_msg: reason } = data?.base_resp ?? {};
  if (code !== 0) {
    throw new SearchRefusedError(
      `${reason || "search refused"} (${code})`,
      HTTP_STATUS_BY_MINIMAX_CODE.get(code) ?? 502,
    );
  }
  return Array.isArray(data?.organic) ? data.organic : [];
}
