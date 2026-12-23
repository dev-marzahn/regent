export async function requestJson(url: string, init?: RequestInit, failure?: string) {
  const res = await fetch(url, {
    cache: "no-store",
    headers: { "Content-Type": "application/json" },
    ...init,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || failure || `Request failed (${res.status})`);
  return data;
}
