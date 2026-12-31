"use client";

import { useCallback, useRef, useState } from "react";
import { usePublicKey, type KeyProblem } from "./usePublicKey";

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

export function useEndpointCheck() {
  const [isChecking, setIsChecking] = useState(false);
  const [result, setResult] = useState<CheckResult | null>(null);
  const running = useRef<Endpoint | null>(null);
  const clear = useCallback(() => {
    running.current = null;
    setIsChecking(false);
    setResult(null);
  }, []);
  const publicKey = usePublicKey(clear);

  const check = async (endpoint: Endpoint) => {
    clear();
    if (publicKey.refuse()) return;
    running.current = endpoint;
    setIsChecking(true);
    const answer = await requestCheck({ ...endpoint, encryptionPublicKey: publicKey.key });
    if (running.current !== endpoint) return;
    setIsChecking(false);
    setResult(answer);
    if (answer.keyProblem) publicKey.showProblem(answer.keyProblem);
  };

  const lostItsExplanation = Boolean(result?.keyProblem) && !publicKey.error;

  return { publicKey, check, clear, isChecking, result: lostItsExplanation ? null : result };
}
