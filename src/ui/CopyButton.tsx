"use client";

import { useEffect, useRef, useState, type ReactNode } from "react";
import { BUTTON_SIZES, Button, ICON_WIDTHS, type ButtonSize } from "./Button";
import { cn } from "./cn";
import { Icon } from "./Icon";
import { ResultNote, type Result } from "./SettingRow";
import { readMotionMs } from "./live/motion";

const FADE =
  "col-start-1 row-start-1 transition-opacity duration-[var(--motion-effects-fast-duration)] ease-effects-fast motion-reduce:transition-none";
const COPY_FAILED: Result = { tone: "danger", text: "Couldn't copy" };

type CopyProps = { value: string; label?: string; size?: ButtonSize };

export function CopyAction({
  value,
  label = "Copy",
  size = "sm",
  onResult,
  children,
}: CopyProps & { onResult: (ok: boolean) => void; children?: ReactNode }) {
  const [copied, setCopied] = useState(false);
  const copiedTimer = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => () => clearTimeout(copiedTimer.current), []);
  const copy = async () => {
    clearTimeout(copiedTimer.current);
    try {
      if (!navigator.clipboard?.writeText) throw new Error("Clipboard unavailable");
      await navigator.clipboard.writeText(value);
      onResult(true);
      setCopied(true);
      copiedTimer.current = setTimeout(
        () => setCopied(false),
        readMotionMs("--motion-copy-feedback"),
      );
    } catch {
      setCopied(false);
      onResult(false);
    }
  };
  const px = BUTTON_SIZES[size].iconOnly;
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
      {children}
    </span>
  );
}

export function CopyButton(props: CopyProps) {
  const [failed, setFailed] = useState(false);
  return (
    <CopyAction {...props} onResult={(ok) => setFailed(!ok)}>
      <ResultNote
        result={failed ? COPY_FAILED : null}
        onDismiss={() => setFailed(false)}
        className="absolute end-0 top-full z-30 mt-1 whitespace-nowrap shadow-elev"
      />
    </CopyAction>
  );
}
