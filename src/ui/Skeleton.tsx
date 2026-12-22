"use client";

import { useRef } from "react";
import { cn } from "./cn";
import { useSkeletonExit } from "./live/useSkeletonExit";

export function Skeleton({ className }: { className?: string }) {
  const ref = useRef<HTMLSpanElement>(null);
  useSkeletonExit(ref);
  return (
    <span ref={ref} aria-hidden className={cn("skeleton block rounded bg-surface-2", className)} />
  );
}

export function ListSkeleton({ rows = 8 }: { rows?: number }) {
  return (
    <div className="space-y-1 pt-2" aria-hidden>
      {Array.from({ length: rows }, (_, i) => (
        <div key={i} className="flex min-h-(--cf-list-row) items-center gap-3 px-2.5">
          <Skeleton className="size-(--cf-avatar) shrink-0 rounded-pill" />
          <div className="flex-1">
            <Skeleton className="h-(--type-body-large-touch-line-height) w-32 lg:h-(--type-body-large-dense-line-height)" />
            <Skeleton className="h-(--type-body-small-touch-line-height) w-20 lg:h-(--type-body-small-dense-line-height)" />
          </div>
        </div>
      ))}
    </div>
  );
}
