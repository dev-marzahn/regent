"use client";

import { isAnthropicCompatibleProvider } from "@/shared/constants/providers";
import type { KeyCheck } from "@/shared/hooks/useKeyCheck";
import { ResultNote } from "@/ui";
import Badge from "./Badge";

export function KeyCheckResult({
  provider,
  keyCheck,
}: {
  provider: string;
  keyCheck: KeyCheck | null;
}) {
  const explainsFailure = isAnthropicCompatibleProvider(provider);
  const failedLabel = explainsFailure ? "Failed" : "Invalid";
  const message = explainsFailure && !keyCheck?.valid ? keyCheck?.error : null;

  return (
    <>
      {keyCheck && (
        <Badge variant={keyCheck.valid ? "success" : "error"} className="self-start">
          {keyCheck.valid ? "Valid" : failedLabel}
        </Badge>
      )}
      <ResultNote
        result={message ? { tone: "danger", text: message } : null}
        className="wrap-anywhere"
      />
    </>
  );
}
