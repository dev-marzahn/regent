import type { ReactNode } from "react";
import { cn } from "./cn";
import { PageOrFileLink } from "./PageOrFileLink";

const NEW_TAB = { target: "_blank", rel: "noopener noreferrer" };
const TAP_AREA = "flex min-h-(--ui-target) w-fit min-w-(--ui-target) items-center gap-(--space-2)";
const RING_WITHIN_HEIGHT =
  "ui-control ui-no-state-layer rounded-tag [--ui-outline-inset:calc(var(--focus-offset)+var(--focus-width))_0px]";
const TONES = {
  accent: "text-accent-text underline underline-offset-2",
  quiet: "text-body-small text-text-subtle hover:text-text",
} as const;

export function LinkBelow({
  href,
  newTab = false,
  tone = "accent",
  children,
}: {
  href: string;
  newTab?: boolean;
  tone?: keyof typeof TONES;
  children: ReactNode;
}) {
  return (
    <PageOrFileLink
      href={href}
      {...(newTab && NEW_TAB)}
      className={cn(TAP_AREA, RING_WITHIN_HEIGHT, TONES[tone])}
    >
      {children}
    </PageOrFileLink>
  );
}
