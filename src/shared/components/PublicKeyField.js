"use client";

import { PUBLIC_KEY_HINT, PUBLIC_KEY_LABEL } from "@/shared/hooks/usePublicKey";
import { Note } from "@/ui";
import Button from "./Button";
import Input from "./Input";

export default function PublicKeyField({ publicKey }) {
  const { isSaved, isRemoved, error, inputProps, remove, undo } = publicKey;
  return (
    <div className="flex flex-col gap-(--space-8)">
      <div className="flex gap-(--space-8)">
        <Input
          label={PUBLIC_KEY_LABEL}
          hint={isRemoved ? undefined : PUBLIC_KEY_HINT}
          error={error}
          className="min-w-0 flex-1"
          inputClassName="font-mono"
          {...inputProps}
        />
        {isSaved && (
          <div className="pt-5.5 md:pt-5">
            <Button variant="secondary" onClick={isRemoved ? undo : remove}>
              {isRemoved ? "Undo" : "Remove"}
            </Button>
          </div>
        )}
      </div>
      <Note tone="warning" open={isRemoved}>
        After you save, requests to this endpoint go out unencrypted, so its host can read them. If
        Regent&apos;s decryption server still runs there, it refuses them.
      </Note>
    </div>
  );
}
