"use client";

import { createContext, useContext, type ReactNode } from "react";
import { cn } from "./cn";
import { Tag } from "./Tag";

type TaggedBuildKind = "canary" | "nightly";
type ReleasedBuildKind = TaggedBuildKind | "stable";
export type BuildKind = ReleasedBuildKind | "development";

export type BuildInfo =
  | { version: string; buildKind: ReleasedBuildKind }
  | { version: null; buildKind: "development" };

const BuildInfoContext = createContext<BuildInfo | null>(null);

export function BuildInfoProvider({ value, children }: { value: BuildInfo; children: ReactNode }) {
  return <BuildInfoContext.Provider value={value}>{children}</BuildInfoContext.Provider>;
}

function useBuildInfo(): BuildInfo {
  const buildInfo = useContext(BuildInfoContext);
  if (!buildInfo) throw new Error("useBuildInfo must be used inside <BuildInfoProvider>");
  return buildInfo;
}

const BUILD_TAGS = {
  canary: { tone: "warning", label: "Canary" },
  nightly: { tone: "info", label: "Nightly" },
} as const satisfies Record<TaggedBuildKind, { tone: string; label: string }>;

export function hasBuildTag(kind: BuildKind): kind is TaggedBuildKind {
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

export function VersionWithTag({ className, mono }: { className?: string; mono?: boolean }) {
  const { version, buildKind } = useBuildInfo();
  if (buildKind === "development") return <span className={className}>Development build</span>;
  const versionClassName = cn(className, mono && "font-mono");
  if (!hasBuildTag(buildKind)) return <span className={versionClassName}>v{version}</span>;
  return (
    <bdi dir="ltr">
      <span className={cn(versionClassName, "break-all")}>v{version.slice(0, -1)}</span>
      <span className="whitespace-nowrap">
        <span className={versionClassName}>{version.slice(-1)}</span>
        <BuildTag kind={buildKind} className="ms-1.5 align-middle" />
      </span>
    </bdi>
  );
}
