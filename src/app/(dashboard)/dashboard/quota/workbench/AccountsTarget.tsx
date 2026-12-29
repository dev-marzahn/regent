"use client";

import {
  useId,
  useRef,
  useState,
  type CSSProperties,
  type PointerEvent,
  type ReactNode,
} from "react";
import { MenuItem, Popover } from "@/ui";
import { cn } from "@/ui/cn";
import { useHoldAccountsWhile } from "./heldAccounts";
import { ResetCountdown } from "./parts";
import { pctText, type QuotaAccount, type QuotaWindow } from "./useQuota";

export interface AccountChoice {
  key: string;
  accountId: string;
  name: string;
  detail: string;
  resetAt: string | null;
}

export const leftText = (w: QuotaWindow) =>
  w.remaining != null || w.credit ? `${pctText(w)} left` : pctText(w);

export const choiceOf = (a: QuotaAccount, w: QuotaWindow, facts: string[] = []): AccountChoice => ({
  key: `${a.id}:${w.name}`,
  accountId: a.id,
  name: a.label,
  detail: [...facts, leftText(w)].join(" · "),
  resetAt: w.resetAt ?? null,
});

export const markOnHover = (id: string | null, onHover?: (id: string | null) => void) => ({
  onPointerEnter: (e: PointerEvent) => {
    if (e.pointerType !== "touch") onHover?.(id);
  },
  onPointerLeave: () => onHover?.(null),
});

export function AccountsTarget({
  choices,
  name,
  nameToOpen,
  describedBy,
  now,
  onPick,
  className,
  style,
  children,
}: {
  choices: AccountChoice[];
  name: string;
  nameToOpen: (only: AccountChoice) => string;
  describedBy: string;
  now: number;
  onPick?: (accountId: string) => void;
  className: string;
  style?: CSSProperties;
  children: ReactNode;
}) {
  const [listed, setListed] = useState<AccountChoice[] | null>(null);
  useHoldAccountsWhile(listed !== null);
  const ref = useRef<HTMLButtonElement>(null);
  const nameId = useId();
  if (!onPick || (!choices.length && !listed))
    return (
      <div className={className} style={style}>
        {children}
      </div>
    );

  const opensAtOnce = !listed && choices.every((c) => c.accountId === choices[0].accountId);
  const close = () => setListed(null);
  const press = () => {
    if (opensAtOnce) onPick(choices[0].accountId);
    else setListed(listed ? null : choices);
  };
  return (
    <>
      <button
        ref={ref}
        type="button"
        aria-haspopup={opensAtOnce ? undefined : "menu"}
        aria-expanded={opensAtOnce ? undefined : !!listed}
        aria-labelledby={nameId}
        aria-describedby={describedBy}
        onClick={press}
        className={cn("ui-control block w-full text-start focus-visible:z-1", className)}
        style={style}
      >
        <span id={nameId} className="sr-only">
          {opensAtOnce ? nameToOpen(choices[0]) : name}
        </span>
        <span aria-hidden className="contents">
          {children}
        </span>
      </button>
      {!opensAtOnce && (
        <Popover
          open={!!listed}
          onClose={close}
          anchorRef={ref}
          side="bottom-start"
          className="max-h-[min(var(--space-32)*12,var(--anchor-room))] w-(--anchor-width) max-w-[calc(var(--space-32)*12)] scroll-py-(--space-4)"
        >
          {listed?.map((c) => (
            <MenuItem
              key={c.key}
              wrap
              detail={c.detail}
              trailing={
                c.resetAt && (
                  <span className="shrink-0 whitespace-nowrap text-body-small tabular-nums text-text-muted">
                    <ResetCountdown at={c.resetAt} now={now} />
                  </span>
                )
              }
              onClick={() => {
                close();
                onPick(c.accountId);
              }}
            >
              {c.name}
            </MenuItem>
          ))}
        </Popover>
      )}
    </>
  );
}
