"use client";

import { useState } from "react";
import { getProviderIconSrc, markProviderIconMissing } from "@/shared/utils/providerIcon";
import { cn } from "./cn";

const BUNDLED_ICON = /^\/providers\/([^/]+)\.png$/i;

function iconSource(src?: string | null, providerId?: string) {
  if (!src) return providerId ? getProviderIconSrc(providerId) : null;
  const bundled = src.match(BUNDLED_ICON);
  return bundled ? getProviderIconSrc(bundled[1]) : src;
}

const SHAPES = {
  row: "size-(--cf-avatar) rounded-pill",
  tile: "size-(--image-tile) rounded-brand",
};

export function ProviderLogo({
  providerId,
  src,
  name,
  size = 22,
  className,
}: {
  providerId?: string;
  src?: string | null;
  name: string;
  size?: number | keyof typeof SHAPES;
  className?: string;
}) {
  const source = iconSource(src, providerId);
  const [failedSource, setFailedSource] = useState<string | null>(null);
  const inline = typeof size === "number";
  const box = cn(
    "inline-grid shrink-0 place-items-center overflow-hidden",
    inline ? "rounded-small" : SHAPES[size],
  );
  const style = inline ? { width: size, height: size } : undefined;
  if (!source || failedSource === source) {
    return (
      <span
        role="img"
        aria-label={name}
        style={style}
        className={cn(
          box,
          inline ? "text-label-medium" : "text-title-medium",
          "bg-accent-container text-on-accent-container select-none",
          className,
        )}
      >
        {(name.trim()[0] ?? "?").toUpperCase()}
      </span>
    );
  }
  return (
    <span
      style={style}
      className={cn(box, !inline && "border border-border bg-surface", className)}
    >
      <img
        src={source}
        alt={name}
        loading="lazy"
        decoding="async"
        className={cn("object-contain", inline ? "size-full" : "size-[70%] rounded-small")}
        onError={() => {
          const bundled = source.match(BUNDLED_ICON);
          if (bundled) markProviderIconMissing(bundled[1]);
          setFailedSource(source);
        }}
      />
    </span>
  );
}
