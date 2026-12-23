"use client";

import { useState, type ReactNode, type Ref } from "react";
import { cn } from "./cn";
import { CopyAction } from "./CopyButton";
import { Panel } from "./Panel";
import { ResultNote, type Result } from "./SettingRow";

const COPY_FAILED: Result = {
  tone: "danger",
  text: "Couldn't copy. Select the text and copy it by hand.",
};

export function CodeBlock({
  title,
  meta,
  actions,
  copy,
  copyLabel,
  text,
  wrap,
  muted,
  inset,
  children,
  className,
  preClassName,
  preRef,
  label,
}: {
  title?: ReactNode;
  meta?: ReactNode;
  actions?: ReactNode;
  copy?: string;
  copyLabel?: string;
  text?: ReactNode;
  wrap?: boolean;
  muted?: boolean;
  inset?: boolean;
  children?: ReactNode;
  className?: string;
  preClassName?: string;
  preRef?: Ref<HTMLPreElement>;
  label?: string;
}) {
  const [failedCopy, setFailedCopy] = useState<string>();
  if (failedCopy != null && failedCopy !== copy) setFailedCopy(undefined);
  const header = title != null || meta != null || actions != null || copy != null;
  const Frame = inset ? "div" : Panel;
  return (
    <div className="grid grid-cols-1 gap-(--space-8)">
      <Frame
        className={cn(
          "overflow-hidden",
          inset && "rounded-brand border border-border-subtle bg-bg-alt text-text",
          className,
        )}
      >
        {header && (
          <div className="flex flex-wrap items-center gap-x-(--space-8) gap-y-(--space-4) border-b border-border-subtle p-(--space-4) ps-(--space-16) text-label-medium text-text-muted">
            {title != null && <span className="text-text">{title}</span>}
            {meta}
            <div className="ms-auto flex items-center gap-(--space-4)">
              {actions}
              {copy != null && (
                <CopyAction
                  value={copy}
                  label={copyLabel}
                  size="md"
                  onResult={(ok) => setFailedCopy(ok ? undefined : copy)}
                />
              )}
            </div>
          </div>
        )}
        {children}
        {text != null && (
          <pre
            ref={preRef}
            tabIndex={0}
            aria-label={label ?? (typeof title === "string" ? title : "Code")}
            className={cn(
              "cf-code-scroll overflow-auto px-(--space-16) py-(--space-12) text-code",
              wrap && "whitespace-pre-wrap break-all",
              muted ? "text-text-muted" : "text-text",
              children != null && "border-t border-border-subtle",
              preClassName,
            )}
          >
            {text}
          </pre>
        )}
      </Frame>
      <ResultNote
        result={failedCopy != null ? COPY_FAILED : null}
        onDismiss={() => setFailedCopy(undefined)}
      />
    </div>
  );
}
