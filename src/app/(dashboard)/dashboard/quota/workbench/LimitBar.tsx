"use client";

import { useId } from "react";
import { cn } from "@/ui/cn";
import { AccountsTarget, choiceOf, leftText, markOnHover } from "./AccountsTarget";
import { ResetCountdown } from "./parts";
import {
  EXHAUSTED,
  barTone,
  pctText,
  providerName,
  untilText,
  type QuotaAccount,
  type QuotaWindow,
} from "./useQuota";

export interface LimitPiece {
  a: QuotaAccount;
  w: QuotaWindow;
}

export function LimitBar({
  provider,
  label,
  pieces,
  now,
  hover,
  setHover,
  onPick,
}: {
  provider: string;
  label: string;
  pieces: LimitPiece[];
  now: number;
  hover: string | null;
  setHover: (id: string | null) => void;
  onPick: (id: string) => void;
}) {
  const figuresId = useId();
  const name = `${providerName(provider)}, ${label}`;
  const pct = pieces.filter((p) => p.w.remaining != null);
  const sum = pct.reduce((s, p) => s + (p.w.remaining ?? 0), 0) / 100;
  const usable = pct.filter((p) => (p.w.remaining ?? 0) > EXHAUSTED).length;
  const nextReset = pieces
    .map((p) => p.w.resetAt)
    .filter((r): r is string => !!r && new Date(r).getTime() > now)
    .sort()[0];
  return (
    <AccountsTarget
      choices={pieces.map(({ a, w }) => choiceOf(a, w))}
      name={name}
      nameToOpen={(only) => `${name}: open ${only.name}, ${only.detail}`}
      describedBy={figuresId}
      now={now}
      onPick={onPick}
      className="-mx-(--space-8) w-[calc(100%+var(--space-16))] rounded-medium px-(--space-8) py-(--space-6)"
    >
      <span className="flex items-baseline justify-between gap-2">
        <span className="text-text-muted">{label}</span>
        <span id={figuresId} className="tabular-nums">
          {pct.length ? (
            <>
              <b className={cn("font-semibold", usable === 0 && "text-danger-text")}>{usable}</b>
              <span className="text-text-muted">
                {" "}
                of {pct.length} usable · {sum.toFixed(1)} accounts&rsquo; worth
              </span>
            </>
          ) : (
            <span className="text-text-muted">{pctText(pieces[0].w)}</span>
          )}
          {nextReset && (
            <span className="text-text-subtle">
              {" "}
              · <ResetCountdown at={nextReset} now={now} />
            </span>
          )}
        </span>
      </span>
      <span className="mt-1 flex gap-0.5">
        {pieces.map(({ a, w }) => (
          <span
            key={`${a.id}:${w.name}`}
            {...markOnHover(a.id, setHover)}
            title={`${a.label}: ${leftText(w)}${w.resetAt ? ` · resets in ${untilText(w.resetAt, now)}` : ""}`}
            className={cn(
              "relative h-2.5 flex-1 overflow-hidden rounded-[3px] bg-surface-3 transition",
              hover && hover !== a.id && "opacity-40",
            )}
          >
            <span
              className={cn("absolute inset-y-0 start-0", barTone(w.remaining))}
              style={{
                width: w.remaining == null ? "100%" : `${Math.max(0, w.remaining)}%`,
                opacity: w.remaining == null ? 0.35 : 1,
              }}
            />
          </span>
        ))}
      </span>
    </AccountsTarget>
  );
}
