import type { ReactNode } from "react";
import { cn } from "./cn";
import { Skeleton } from "./Skeleton";

const BOX =
  "flex min-h-(--control-s) min-w-0 items-start gap-(--space-12) rounded-brand bg-container-high px-(--space-12)";
const TEXT = "min-w-0 flex-1 py-[calc((var(--control-s)-1lh)/2)]";

export function ValueField({
  children,
  wrap,
  buttons,
  className,
}: {
  children: string;
  wrap?: boolean;
  buttons?: ReactNode;
  className?: string;
}) {
  return (
    <div className={cn(BOX, !!buttons && "pe-(--space-4)", className)}>
      <code
        title={wrap ? undefined : children}
        className={cn(TEXT, "text-code text-text", wrap ? "break-all" : "truncate")}
      >
        {children}
      </code>
      {buttons && (
        <div className="flex shrink-0 gap-(--space-16) py-(--space-4) lg:gap-(--space-4)">
          {buttons}
        </div>
      )}
    </div>
  );
}

export function ValueFieldMessage({
  tone = "neutral",
  children,
}: {
  tone?: "neutral" | "danger";
  children: ReactNode;
}) {
  return (
    <div className={BOX}>
      <span
        className={cn(
          TEXT,
          "text-body-large",
          tone === "danger" ? "text-danger-text" : "text-text-muted",
        )}
      >
        {children}
      </span>
    </div>
  );
}

export function ValueFieldSkeleton() {
  return <Skeleton className="h-(--control-s) rounded-brand" />;
}
