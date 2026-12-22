"use client";

import { useRef } from "react";
import { cn } from "./cn";
import { useSkeletonExit } from "./live/useSkeletonExit";

export function Skeleton({ className }: { className?: string }) {
  const ref = useRef<HTMLSpanElement>(null);
  useSkeletonExit(ref);
  return (
    <span ref={ref} aria-hidden className={cn("skeleton block rounded bg-surface-3", className)} />
  );
}

export function ListSkeleton({ rows = 8 }: { rows?: number }) {
  return (
    <div className="space-y-1 pt-2" aria-hidden>
      {Array.from({ length: rows }, (_, i) => (
        <div key={i} className="flex min-h-(--cf-list-row) items-center gap-3 px-2.5">
          <Skeleton className="size-(--cf-avatar) shrink-0 rounded-pill" />
          <div className="flex-1 space-y-1.5">
            <Skeleton className="h-3 w-32" />
            <Skeleton className="h-2.5 w-20" />
          </div>
        </div>
      ))}
    </div>
  );
}
