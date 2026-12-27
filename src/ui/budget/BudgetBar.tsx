import { ProgressBar } from "../ProgressBar";

export type BudgetPeriod = "day" | "month";

export interface BudgetLimits {
  period: BudgetPeriod;
  spendLimit: number | null;
  tokenLimit: number | null;
  requestLimit: number | null;
}

export interface BudgetUse {
  spend: number;
  tokens: number;
  requests: number;
}

export interface BudgetStanding {
  state: "ok" | "warning" | "over";
  blocked: boolean;
}

export interface ReachableLimit {
  kind: keyof BudgetUse;
  used: number;
  limit: number;
  ratio: number;
}

const LIMIT_LABELS = { spend: "Spend", tokens: "Tokens", requests: "Requests" } as const;

export function closestLimit(budget: BudgetLimits, use: BudgetUse): ReachableLimit {
  const limitOf = (kind: ReachableLimit["kind"], limit: number | null) =>
    limit === null ? [] : [{ kind, used: use[kind], limit, ratio: use[kind] / limit }];
  return [
    ...limitOf("spend", budget.spendLimit),
    ...limitOf("tokens", budget.tokenLimit),
    ...limitOf("requests", budget.requestLimit),
  ].reduce((closest, next) => (next.ratio > closest.ratio ? next : closest));
}

function toneAndWord(ratio: number, { state, blocked }: BudgetStanding) {
  if (blocked) return { tone: "danger", word: "Blocked" } as const;
  if (ratio > 1) return { tone: "danger", word: "Over the limit" } as const;
  if (ratio === 1) return { tone: "danger", word: "Limit reached" } as const;
  if (state !== "ok") return { tone: "warning", word: "Near the limit" } as const;
  return { tone: "success", word: "On track" } as const;
}

interface BudgetBarProps {
  budget: BudgetLimits;
  use: BudgetUse;
  standing: BudgetStanding;
  keyName?: string;
}

export function BudgetBar({ budget, use, standing, keyName }: BudgetBarProps) {
  const { kind, ratio } = closestLimit(budget, use);
  const period = budget.period === "day" ? "today" : "this month";
  return (
    <ProgressBar
      label={`${LIMIT_LABELS[kind]} ${period}`}
      spokenSubject={keyName}
      ratio={ratio}
      {...toneAndWord(ratio, standing)}
    />
  );
}
