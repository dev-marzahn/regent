"use client";

import { useEffect, useRef, useState } from "react";
import { BUTTON_SIZES, Button, ICON_WIDTHS, IconButton, type ButtonSize } from "./Button";
import { cn } from "./cn";
import { Icon } from "./Icon";
import { Note } from "./SettingRow";
import { prefersReducedMotion, readMotionMs } from "./live/motion";

const FADE =
  "col-start-1 row-start-1 transition-opacity duration-[var(--motion-effects-fast-duration)] ease-effects-fast motion-reduce:transition-none";
const NOTE_FADE =
  "absolute end-0 top-full z-30 mt-1 flex items-center gap-1 whitespace-nowrap rounded-brand border border-danger-border bg-surface px-2 py-0.5 shadow-elev transition-opacity duration-[var(--motion-effects-default-duration)] ease-effects-default starting:opacity-0 motion-reduce:transition-none";

type CopyProps = { value: string; label?: string; size?: ButtonSize };

export function CopyButton({ value, label = "Copy", size = "sm" }: CopyProps) {
  const [copied, setCopied] = useState(false);
  const [note, setNote] = useState<"hidden" | "open" | "closing">("hidden");
  const noteRef = useRef(note);
  const timers = useRef<Array<ReturnType<typeof setTimeout> | undefined>>([]);
  useEffect(() => () => timers.current.forEach((id) => clearTimeout(id)), []);
  const setNoteState = (next: "hidden" | "open" | "closing") => {
    noteRef.current = next;
    setNote(next);
  };
  const after = (i: 0 | 1, fn: () => void, tok: `--motion-${string}`) => {
    clearTimeout(timers.current[i]);
    timers.current[i] = setTimeout(fn, readMotionMs(tok));
  };
  const closeNote = () => {
    if (noteRef.current !== "open") return;
    clearTimeout(timers.current[1]);
    if (prefersReducedMotion()) return setNoteState("hidden");
    setNoteState("closing");
    after(1, () => setNoteState("hidden"), "--motion-effects-default-duration");
  };
  const copy = async () => {
    clearTimeout(timers.current[0]);
    try {
      if (!navigator.clipboard?.writeText) throw new Error("Clipboard unavailable");
      await navigator.clipboard.writeText(value);
      closeNote();
      setCopied(true);
      after(0, () => setCopied(false), "--motion-copy-feedback");
    } catch {
      clearTimeout(timers.current[1]);
      setCopied(false);
      setNoteState("open");
    }
  };
  const px = BUTTON_SIZES[size].icon;
  const noteCls = cn(NOTE_FADE, note === "closing" && "opacity-0");
  const checkCls = cn(FADE, "text-success-text", !copied && "opacity-0");
  return (
    <span className="relative inline-flex items-center">
      <Button
        variant="ghost"
        size={size}
        iconOnly
        aria-label={label}
        title={label}
        data-copied={copied ? "true" : undefined}
        className={cn("px-0", ICON_WIDTHS[size].uniform)}
        onClick={() => void copy()}
      >
        <span className="inline-grid place-items-center">
          <Icon name="content_copy" size={px} className={cn(FADE, copied && "opacity-0")} />
          <Icon name="check" size={px} className={checkCls} />
        </span>
      </Button>
      <span className="sr-only" aria-live="polite">
        {copied ? "Copied" : ""}
      </span>
      {note !== "hidden" && (
        <span role="alert" data-state={note === "open" ? "open" : "closed"} className={noteCls}>
          <Note tone="danger">Couldn&apos;t copy</Note>
          <IconButton icon="close" label="Dismiss" size="sm" width="narrow" onClick={closeNote} />
        </span>
      )}
    </span>
  );
}
