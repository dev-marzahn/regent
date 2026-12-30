// Fail-closed TLS verification hint: one warning line per upstream host (bounded),
// so a second broken provider still gets a TLS-specific log line. Remembers at most
// 64 hosts.

export function createTlsFailureHint({ warn = console.warn } = {}) {
  const seen = new Set();
  return function hint(address, err) {
    if (seen.has(address) || seen.size >= 64) return false;
    seen.add(address);
    warn(
      `[ProxyFetch] TLS cert verification failed (${err?.cause?.code || err?.code}): ${address}. ` +
        "Behind a TLS-inspecting proxy, add its CA with NODE_EXTRA_CA_CERTS in the server's own " +
        "environment (or, at your own risk, set REGENT_ALLOW_INSECURE_TLS=1).",
    );
    return true;
  };
}
