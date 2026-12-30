"use client";

import { useCallback, useState } from "react";

export interface KeyCheck {
  valid: boolean;
  error?: string | null;
}
interface KeyCheckRequest {
  provider: string;
  apiKey: string;
  providerSpecificData?: Record<string, unknown>;
}

async function requestKeyCheck(request: KeyCheckRequest): Promise<KeyCheck> {
  try {
    const res = await fetch("/api/providers/validate", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(request),
    });
    const { valid, error } = (await res.json()) as Partial<KeyCheck>;
    return { valid: Boolean(valid), error };
  } catch {
    return { valid: false };
  }
}

export function useKeyCheck(apiKey: string) {
  const [latest, setLatest] = useState<{ apiKey: string; result: KeyCheck | null } | null>(null);
  const forgetKeyCheck = useCallback(() => setLatest(null), []);

  const checkKey = async (request: KeyCheckRequest) => {
    const started = { apiKey: request.apiKey, result: null };
    setLatest(started);
    const result = await requestKeyCheck(request);
    setLatest((current) => (current === started ? { ...started, result } : current));
    return result.valid;
  };

  return {
    keyCheck: latest?.apiKey === apiKey ? latest.result : null,
    validating: latest !== null && latest.result === null,
    checkKey,
    forgetKeyCheck,
  };
}
