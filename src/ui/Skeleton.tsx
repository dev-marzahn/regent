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
    <div className="ui-list-group" aria-hidden>
      <Skeleton className="text-label-medium mx-(--gutter-list-header) mb-1 h-[1lh] w-24" />
      {Array.from({ length: rows }, (_, i) => (
        <div key={i} className="ui-list-row">
          <Skeleton className="size-(--cf-avatar) shrink-0 rounded-pill" />
          <div className="flex-1">
            <Skeleton className="text-title-medium h-[1lh] w-32" />
            <Skeleton className="text-body-medium h-[1lh] w-20" />
          </div>
        </div>
      ))}
    </div>
  );
}
