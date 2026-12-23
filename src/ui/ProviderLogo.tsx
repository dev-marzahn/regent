"use client";

import { useState } from "react";
import { getProviderIconSrc, markProviderIconMissing } from "@/shared/utils/providerIcon";
import { cn } from "./cn";

const BUNDLED_ICON = /^\/providers\/([^/]+)\.png$/i;

const DARK_MARKS_ON_CLEAR_GROUND = new Set([
  "chutes",
  "coqui",
  "desearch",
  "elevenlabs",
  "featherless",
  "grok-cli",
  "grok-web",
  "kilo-gateway",
  "llm7",
  "novita",
  "ollama",
  "ollama-local",
  "sambanova",
  "tavily",
  "tencent",
  "venice",
  "vercel",
  "vercel-ai-gateway",
  "windsurf",
  "xai",
  "xquik",
]);

function iconSource(src?: string | null, providerId?: string, apiType?: string) {
  if (!src) return providerId ? getProviderIconSrc(providerId, apiType) : null;
  const bundled = src.match(BUNDLED_ICON);
  return bundled ? getProviderIconSrc(bundled[1]) : src;
}

const SHAPES = {
  row: "size-(--cf-avatar) rounded-pill",
  tile: "size-(--image-tile) rounded-brand",
};

export function ProviderLogo({
  providerId,
  apiType,
  src,
  name,
  size = 22,
  className,
}: {
  providerId?: string;
  apiType?: string;
  src?: string | null;
  name: string;
  size?: number | keyof typeof SHAPES;
  className?: string;
}) {
  const source = iconSource(src, providerId, apiType);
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
  const bundledId = source.match(BUNDLED_ICON)?.[1];
  const needsLightBacking = bundledId && DARK_MARKS_ON_CLEAR_GROUND.has(bundledId);
  return (
    <span
      style={style}
      className={cn(
        box,
        !inline && "border border-border bg-surface",
        needsLightBacking && "dark:bg-inverse",
        needsLightBacking && inline && "dark:p-(--space-2)",
        className,
      )}
    >
      <img
        src={source}
        alt={name}
        loading="lazy"
        decoding="async"
        className={cn("object-contain", inline ? "size-full" : "size-[70%] rounded-small")}
        onError={() => {
          if (bundledId) markProviderIconMissing(bundledId);
          setFailedSource(source);
        }}
      />
    </span>
  );
}
