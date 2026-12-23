"use client";

import { useState } from "react";
import { Button } from "./Button";
import { Note } from "./SettingRow";

type EditorRequest = "save" | "remove";

export function useEditorRequests() {
  const [busy, setBusy] = useState<EditorRequest | null>(null);
  const [error, setError] = useState<string | null>(null);

  const run = async (step: EditorRequest, request: () => Promise<void>, onDone?: () => void) => {
    setBusy(step);
    setError(null);
    try {
      await request();
      onDone?.();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(null);
    }
  };
  return { busy, error, run };
}

export function EditorFooter({
  requests: { busy, error, run },
  saveLabel,
  removeLabel,
  onSave,
  onRemove,
  onClose,
}: {
  requests: ReturnType<typeof useEditorRequests>;
  saveLabel: string;
  removeLabel: string;
  onSave: () => Promise<void>;
  onRemove?: () => Promise<void>;
  onClose: () => void;
}) {
  return (
    <>
      {error && (
        <Note tone="danger" className="w-full">
          {error}
        </Note>
      )}
      {onRemove && (
        <Button
          variant="dangerTonal"
          icon="delete"
          loading={busy === "remove"}
          disabled={busy === "save"}
          onClick={() => void run("remove", onRemove, onClose)}
        >
          {removeLabel}
        </Button>
      )}
      <Button variant="ghost" onClick={onClose} disabled={!!busy}>
        Cancel
      </Button>
      <Button
        variant="primary"
        icon="save"
        loading={busy === "save"}
        disabled={busy === "remove"}
        onClick={() => void run("save", onSave, onClose)}
      >
        {saveLabel}
      </Button>
    </>
  );
}
