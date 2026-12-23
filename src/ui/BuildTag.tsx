"use client";

import { createContext, useContext, type ReactNode } from "react";
import { cn } from "./cn";
import { Tag } from "./Tag";

export type BuildKind = "canary" | "nightly" | "stable";
type TaggedBuildKind = Exclude<BuildKind, "stable">;

const BuildKindContext = createContext<BuildKind>("stable");

export function BuildKindProvider({ value, children }: { value: BuildKind; children: ReactNode }) {
  return <BuildKindContext.Provider value={value}>{children}</BuildKindContext.Provider>;
}

export function useBuildKind(): BuildKind {
  return useContext(BuildKindContext);
}

const BUILD_TAGS = {
  canary: { tone: "warning", label: "Canary" },
  nightly: { tone: "info", label: "Nightly" },
} as const satisfies Record<TaggedBuildKind, { tone: string; label: string }>;

export function hasBuildTag(kind: BuildKind | undefined): kind is TaggedBuildKind {
  return kind === "canary" || kind === "nightly";
}

export function BuildTag({ kind, className }: { kind: TaggedBuildKind; className?: string }) {
  const { tone, label } = BUILD_TAGS[kind];
  return (
    <Tag tone={tone} className={cn("font-sans", className)}>
      {label}
    </Tag>
  );
}

export function VersionWithTag({
  version,
  kind,
  versionClassName,
}: {
  version: string;
  kind?: BuildKind;
  versionClassName?: string;
}) {
  const contextKind = useBuildKind();
  const resolvedKind = kind ?? contextKind;
  if (!hasBuildTag(resolvedKind)) {
    return versionClassName ? (
      <span className={versionClassName}>v{version}</span>
    ) : (
      <>v{version}</>
    );
  }
  return (
    <bdi dir="ltr">
      <span className={cn(versionClassName, "break-all")}>v{version.slice(0, -1)}</span>
      <span className="whitespace-nowrap">
        <span className={versionClassName}>{version.slice(-1)}</span>
        <BuildTag kind={resolvedKind} className="ms-1.5 align-middle" />
      </span>
    </bdi>
  );
}
