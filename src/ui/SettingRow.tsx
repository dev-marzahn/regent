"use client";

import { useId, useState, type CSSProperties, type ReactNode, type RefObject } from "react";
import { IconButton } from "./Button";
import { cn } from "./cn";
import { Icon } from "./Icon";
import { Panel } from "./Panel";
import { Skeleton } from "./Skeleton";
import { RowSwitch, type SwitchState } from "./Switch";
import { useNoteMotion } from "./useNoteMotion";

const rowClass = (stack?: boolean) =>
  cn(
    "flex min-h-(--cf-list-row) gap-x-(--space-16) gap-y-(--space-8) py-(--space-12)",
    stack ? "flex-col" : "flex-wrap items-center",
  );
const rowTextClass = (stack?: boolean) =>
  stack ? "min-w-0 sm:max-w-md" : "min-w-1/2 flex-[999_1_0]";

interface RowText {
  title: ReactNode;
  hint?: ReactNode;
}

export interface RowLink {
  label: string;
  href: string;
}

type SettingRowProps = RowText &
  (
    | { toggle: SwitchState; link?: RowLink; children?: never; stack?: never }
    | { toggle?: never; link?: never; children?: ReactNode; stack?: boolean }
  );

function TitleAndHint({
  title,
  hint,
  titleId,
  hintId,
}: RowText & { titleId?: string; hintId?: string }) {
  return (
    <>
      <div id={titleId} className="text-title-medium text-text">
        {title}
      </div>
      {hint && (
        <div id={hintId} className="mt-(--space-2) text-body-medium text-text-muted">
          {hint}
        </div>
      )}
    </>
  );
}

export function SettingRow({ title, hint, toggle, link, children, stack }: SettingRowProps) {
  if (toggle) {
    const row = <SwitchRow title={title} hint={hint} toggle={toggle} />;
    if (!link) return row;
    return (
      <div>
        {row}
        <LinkBelowRow {...link} />
      </div>
    );
  }
  return (
    <div className={rowClass(stack)}>
      <div className={rowTextClass(stack)}>
        <TitleAndHint title={title} hint={hint} />
      </div>
      {children && <div className="min-w-0">{children}</div>}
    </div>
  );
}

function LinkBelowRow({ label, href }: RowLink) {
  return (
    <a
      href={href}
      target="_blank"
      rel="noreferrer"
      className="flex min-h-(--ui-target) w-fit min-w-(--ui-target) items-center gap-(--space-2) text-body-small text-text-subtle hover:text-text lg:mb-(--space-4)"
    >
      {label}
      <Icon name="open_in_new" size={11} />
    </a>
  );
}

function SwitchRow({ title, hint, toggle }: RowText & { toggle: SwitchState }) {
  const titleId = useId();
  const hintId = useId();
  return (
    <div className="grid min-h-(--cf-list-row) grid-cols-1 *:[grid-area:1/1]">
      <RowSwitch
        {...toggle}
        labelledBy={titleId}
        describedBy={hint ? hintId : undefined}
        className="-mx-(--space-12)"
      />
      <div
        className={cn(
          "pointer-events-none relative self-center py-(--space-12) pe-[calc(var(--switch-width)+var(--space-16))] transition-opacity duration-(--motion-effects-fast-duration) ease-effects-fast motion-reduce:[transition:none] [&_:is(a,button)]:pointer-events-auto",
          toggle.disabled && "opacity-(--disabled-alpha)",
        )}
      >
        <TitleAndHint title={title} hint={hint} titleId={titleId} hintId={hintId} />
      </div>
    </div>
  );
}

export function SettingsSection({
  id,
  icon,
  title,
  children,
}: {
  id: string;
  icon?: string;
  title: string;
  children: ReactNode;
}) {
  return (
    <section id={id} className="scroll-mt-6">
      <h2 className="mb-(--space-8) flex items-center gap-(--space-8) px-(--space-16) text-title-large">
        {icon && <Icon name={icon} size={20} className="text-text-muted" />}
        {title}
      </h2>
      <Panel className="divide-y divide-border-subtle px-(--space-16)">{children}</Panel>
    </section>
  );
}

export function SettingRowSkeleton({ stack }: { stack?: boolean }) {
  return (
    <div aria-hidden className={rowClass(stack)}>
      <div className={cn("grid grid-cols-1 gap-(--space-2)", rowTextClass(stack))}>
        <Skeleton className="h-(--type-title-medium-touch-line-height) w-36 max-w-full lg:h-(--type-title-medium-dense-line-height)" />
        <Skeleton className="h-(--type-body-medium-touch-line-height) w-56 max-w-full lg:h-(--type-body-medium-dense-line-height)" />
      </div>
      <Skeleton className="h-(--switch-height) w-(--switch-width) rounded-pill" />
    </div>
  );
}

const NOTE_TONE = {
  neutral: { icon: "chat", mark: "text-text-muted", box: "" },
  success: { icon: "check_circle", mark: "text-success-text", box: "" },
  warning: { icon: "warning", mark: "text-warning-text", box: "" },
  info: { icon: "info", mark: "text-info-text", box: "" },
  danger: {
    icon: "error",
    mark: "text-danger-text",
    box: "border-danger-border bg-danger-soft",
  },
} as const;

type NoteTone = keyof typeof NOTE_TONE;

type NoteProps = {
  tone: NoteTone;
  children: ReactNode;
  open?: boolean;
  action?: ReactNode;
  onDismiss?: () => void;
  className?: string;
};

const NOTE_ICON_SIZE = 20;
const NOTE_STYLE: CSSProperties & Record<"--note-icon-column", string> = {
  "--note-icon-column": `calc(${NOTE_ICON_SIZE}px + var(--space-12))`,
};

function NoteBox({
  ref,
  tone,
  children,
  open,
  action,
  onDismiss,
  className,
}: NoteProps & { ref: RefObject<HTMLDivElement | null>; open: boolean }) {
  const { icon, mark, box } = NOTE_TONE[tone];
  const hasAction = Boolean(action);
  return (
    <div
      ref={ref}
      role={tone === "danger" ? "alert" : "status"}
      data-open={open}
      inert={!open}
      style={NOTE_STYLE}
      className={cn(
        "cf-note items-center gap-(--space-12) rounded-brand border border-border bg-surface px-(--space-16) py-(--space-8) text-body-medium text-text-muted",
        (hasAction || onDismiss) && "pe-(--space-8)",
        box,
        className,
      )}
    >
      <div
        className={cn(
          "flex min-w-0 flex-1 flex-wrap items-center gap-x-(--space-12) ps-(--note-icon-column)",
          hasAction && "self-baseline",
        )}
      >
        <div className="flex min-w-1/2 flex-1 items-center gap-(--space-12)">
          <Icon
            name={icon}
            size={NOTE_ICON_SIZE}
            className={cn("status-fade -ms-(--note-icon-column)", mark)}
          />
          <p className="min-w-0 flex-1 self-baseline py-(--space-6)">{children}</p>
        </div>
        {hasAction && <div className="ms-auto">{action}</div>}
      </div>
      {onDismiss && (
        <div className={cn(hasAction && "cf-level-with-first-line")}>
          <IconButton icon="close" label="Dismiss" width="narrow" onClick={onDismiss} />
        </div>
      )}
    </div>
  );
}

export function Note({ open = true, ...note }: NoteProps) {
  const ref = useNoteMotion(open);
  return <NoteBox ref={ref} open={open} {...note} />;
}

export type Result = { tone: NoteTone; text: string };

export function ResultNote({
  result,
  onDismiss,
  onGone,
  className,
}: {
  result: Result | null;
  onDismiss?: () => void;
  onGone?: () => void;
  className?: string;
}) {
  const open = result !== null;
  const ref = useNoteMotion(open, onGone);
  const [shown, setShown] = useState(result);
  if (result && (result.tone !== shown?.tone || result.text !== shown.text)) setShown(result);
  if (!shown) return null;
  return (
    <NoteBox ref={ref} tone={shown.tone} open={open} onDismiss={onDismiss} className={className}>
      {shown.text}
    </NoteBox>
  );
}
