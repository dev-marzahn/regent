const HTTP_STATUS_BY_FAILURE_CODE = new Map([
  ["invalid_prompt", 400],
  ["rate_limit_exceeded", 429],
]);

export function upstreamFailure(resp, data) {
  const failedInsideOk = data?.status === "failed" || Boolean(data?.error);
  if (resp.ok && !failedInsideOk) return null;

  const fallbackReason = resp.ok ? "Upstream search failed" : `Upstream HTTP ${resp.status}`;
  const reason = data?.error?.message || data?.error || data?.message || fallbackReason;
  return {
    status: resp.ok ? (HTTP_STATUS_BY_FAILURE_CODE.get(data.error?.code) ?? 502) : resp.status,
    error: typeof reason === "string" ? reason : JSON.stringify(reason),
  };
}
