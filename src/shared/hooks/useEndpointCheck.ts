"use client";

import { useCallback, useState } from "react";
import type { KeyProblem, PublicKeySetting } from "./usePublicKey";

interface Endpoint {
  type: string;
  baseUrl: string;
  apiKey: string;
  apiType?: string;
  modelId?: string;
}
interface CheckResult {
  valid: boolean;
  error?: string;
  keyProblem?: KeyProblem;
  dimensions?: number;
}

async function requestCheck(
  endpoint: Endpoint & { encryptionPublicKey: string },
): Promise<CheckResult> {
  try {
    const res = await fetch("/api/provider-nodes/validate", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(endpoint),
    });
    return (await res.json()) as CheckResult;
  } catch {
    return { valid: false, error: "Network error" };
  }
}

export function useEndpointCheck(publicKey: PublicKeySetting) {
  const [isChecking, setIsChecking] = useState(false);
  const [checked, setChecked] = useState<{ key: string; result: CheckResult } | null>(null);
  const clear = useCallback(() => setChecked(null), []);

  const check = async (endpoint: Endpoint) => {
    clear();
    if (publicKey.refuse()) return;
    const { key } = publicKey;
    setIsChecking(true);
    const result = await requestCheck({ ...endpoint, encryptionPublicKey: key });
    setIsChecking(false);
    setChecked({ key, result });
    if (result.keyProblem) publicKey.showProblem(result.keyProblem);
  };

  const isForCurrentKey = checked?.key === publicKey.key;
  const lostItsExplanation = Boolean(checked?.result.keyProblem) && !publicKey.error;

  return {
    check,
    clear,
    isChecking,
    result: checked && isForCurrentKey && !lostItsExplanation ? checked.result : null,
  };
}
