"use client";

import { useCallback, useEffect, useState, type Dispatch, type SetStateAction } from "react";
import { Button } from "../Button";
import { cn } from "../cn";
import { Dialog } from "../Dialog";
import { EditorFooter, useEditorRequests } from "../EditorFooter";
import { Field, Input } from "../Field";
import { requestJson } from "../requestJson";
import { Segmented } from "../Segmented";
import { Note } from "../SettingRow";
import { Switch } from "../Switch";

export type BudgetPeriod = "day" | "month";
export interface Budget {
  enabled: boolean;
  period: BudgetPeriod;
  spendLimit: number | null;
  tokenLimit: number | null;
  requestLimit: number | null;
  warnAt: number[];
  hardStop: boolean;
  contactEmail: string;
}
export interface BudgetStatus {
  periodStart: string;
  resetsAt: string;
  /** Upstream cost this period. */
  cost: number;
  /** What the customer was charged this period (= cost for global). */
  charge?: number;
  /** What the spend limit measures: charge for a key, cost for global. */
  spend?: number;
  spendBasis?: "charge" | "cost";
  tokens: number;
  requests: number;
  ratio: number;
  state: "ok" | "warning" | "over";
  blocked: boolean;
  /** "provider/model" used this period without a price: the spend limit doesn't count them. */
  unpricedModels?: string[];
}
export interface BudgetEntry {
  budget: Budget;
  status: BudgetStatus;
}
interface BudgetList {
  global: BudgetEntry | null;
  keys: Record<string, BudgetEntry>;
}

/** Budgets + their current-period status. `scope` is "global" or an API key id. */
export function useBudgets() {
  const [list, setList] = useState<BudgetList | null>(null);
  const reload = useCallback(async () => {
    try {
      setList(await requestJson("/api/budgets"));
    } catch {
      setList({ global: null, keys: {} });
    }
  }, []);
  useEffect(() => {
    const t = setTimeout(() => void reload(), 0);
    const i = setInterval(() => void reload(), 30_000);
    return () => {
      clearTimeout(t);
      clearInterval(i);
    };
  }, [reload]);

  const save = useCallback(
    async (scope: string, budget: Partial<Budget>) => {
      await requestJson(
        `/api/budgets/${encodeURIComponent(scope)}`,
        { method: "PUT", body: JSON.stringify(budget) },
        "Couldn't save the budget",
      );
      await reload();
    },
    [reload],
  );
  const remove = useCallback(
    async (scope: string) => {
      await requestJson(
        `/api/budgets/${encodeURIComponent(scope)}`,
        { method: "DELETE" },
        "Couldn't remove the budget",
      );
      await reload();
    },
    [reload],
  );
  return { list, reload, save, remove };
}

const money = (n: number) =>
  n.toLocaleString(undefined, { style: "currency", currency: "USD", maximumFractionDigits: 2 });
const count = (n: number) => n.toLocaleString();

/** The metric closest to its limit, as "spent of limit". */
function headline(b: Budget, s: BudgetStatus) {
  const rows: [number, string][] = [];
  const spend = s.spend ?? s.cost;
  const what = s.spendBasis === "charge" ? " charged" : "";
  if (b.spendLimit)
    rows.push([spend / b.spendLimit, `${money(spend)} of ${money(b.spendLimit)}${what}`]);
  if (b.tokenLimit)
    rows.push([s.tokens / b.tokenLimit, `${count(s.tokens)} of ${count(b.tokenLimit)} tokens`]);
  if (b.requestLimit)
    rows.push([
      s.requests / b.requestLimit,
      `${count(s.requests)} of ${count(b.requestLimit)} requests`,
    ]);
  rows.sort((a, z) => z[0] - a[0]);
  return rows[0]?.[1] ?? "";
}

/** "Oct 31, 2026, 12:00 AM UTC" */
export const utc = (iso: string) =>
  `${new Date(iso).toLocaleString(undefined, { timeZone: "UTC", dateStyle: "medium", timeStyle: "short" })} UTC`;

/** Models used this period that have no price, so a spend limit can't see them. */
export function UnpricedNote({ models }: { models: string[] }) {
  return (
    <Note tone="warning">
      Unpriced models: <span className="font-mono">{models.join(", ")}</span>. Spend limits
      don&apos;t count them;{" "}
      <a href="/dashboard/settings/pricing" className="underline underline-offset-2">
        set pricing
      </a>{" "}
      or add a token or request limit.
    </Note>
  );
}

/** Period spend vs limit: one line of text and a bar colored by state. */
export function BudgetMeter({ entry, className }: { entry: BudgetEntry; className?: string }) {
  const { budget: b, status: s } = entry;
  const pct = Math.min(100, Math.round(s.ratio * 100));
  const tone =
    s.state === "over" ? "bg-danger" : s.state === "warning" ? "bg-warning" : "bg-success";
  const period = b.period === "day" ? "today" : "this month";
  return (
    <div className={cn("space-y-1.5", className)}>
      <div className="flex items-baseline justify-between gap-2 text-[12px]">
        <span className="min-w-0 truncate tabular-nums">
          {headline(b, s)} <span className="text-text-muted">{period}</span>
        </span>
        <span
          className={cn(
            "shrink-0 tabular-nums",
            s.state === "over"
              ? "text-danger-text"
              : s.state === "warning"
                ? "text-warning-text"
                : "text-text-muted",
          )}
        >
          {s.blocked ? "Blocked" : `${pct}%`}
        </span>
      </div>
      <div
        role="progressbar"
        aria-label={`Budget used ${period}`}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={pct}
        className="h-1.5 overflow-hidden rounded-full bg-surface-3"
      >
        <div
          className={cn("h-full rounded-full transition-all", tone)}
          style={{ width: `${pct}%` }}
        />
      </div>
      <div className="text-[11px] text-text-subtle">
        {b.enabled ? `Resets ${utc(s.resetsAt)}` : "Paused: not enforced"}
      </div>
      {!!s.unpricedModels?.length && <UnpricedNote models={s.unpricedModels} />}
    </div>
  );
}

const toText = (n: number | null) => (n === null || n === undefined ? "" : String(n));
const toNum = (s: string) => (s.trim() === "" ? null : Number(s.replace(/[$,\s]/g, "")));

interface BudgetFormProps {
  initial: Budget | null;
  forKey: boolean;
  onSave: (b: Partial<Budget>) => Promise<void>;
  onRemove?: () => Promise<void>;
}

interface BudgetDraft {
  period: BudgetPeriod;
  spend: string;
  tokens: string;
  requests: string;
  warn: string;
  hardStop: boolean;
  enabled: boolean;
  contact: string;
}

const toDraft = (b: Budget | null): BudgetDraft => ({
  period: b?.period ?? "month",
  spend: toText(b?.spendLimit ?? null),
  tokens: toText(b?.tokenLimit ?? null),
  requests: toText(b?.requestLimit ?? null),
  warn: (b?.warnAt ?? [80]).join(", "),
  hardStop: b?.hardStop ?? false,
  enabled: b?.enabled ?? true,
  contact: b?.contactEmail ?? "",
});

const toBudget = (draft: BudgetDraft, forKey: boolean): Partial<Budget> => ({
  enabled: draft.enabled,
  period: draft.period,
  spendLimit: toNum(draft.spend),
  tokenLimit: toNum(draft.tokens),
  requestLimit: toNum(draft.requests),
  warnAt: draft.warn
    .split(/[,\s]+/)
    .filter(Boolean)
    .map((x) => Number(x.replace("%", ""))),
  hardStop: draft.hardStop,
  ...(forKey ? { contactEmail: draft.contact.trim() } : {}),
});

function BudgetFields({
  draft: { period, spend, tokens, requests, warn, hardStop, enabled, contact },
  onDraft,
  forKey,
}: {
  draft: BudgetDraft;
  onDraft: Dispatch<SetStateAction<BudgetDraft>>;
  forKey: boolean;
}) {
  const change = (patch: Partial<BudgetDraft>) => onDraft((draft) => ({ ...draft, ...patch }));
  return (
    <div className="space-y-4">
      <Field
        label="Period"
        hint="Resets at 00:00 UTC (daily) or on the 1st of the month, 00:00 UTC (monthly)."
      >
        <Segmented
          label="Period"
          value={period}
          onChange={(next) => change({ period: next })}
          options={[
            { value: "day", label: "Daily" },
            { value: "month", label: "Monthly" },
          ]}
        />
      </Field>
      <div className="grid gap-3 sm:grid-cols-3">
        <Field
          label="Spend limit (USD)"
          hint={forKey ? "What the customer is charged." : "Upstream cost."}
        >
          <Input
            inputMode="decimal"
            value={spend}
            placeholder="50"
            onChange={(e) => change({ spend: e.target.value })}
          />
        </Field>
        <Field label="Token limit">
          <Input
            inputMode="numeric"
            value={tokens}
            placeholder="Optional"
            onChange={(e) => change({ tokens: e.target.value })}
          />
        </Field>
        <Field label="Request limit">
          <Input
            inputMode="numeric"
            value={requests}
            placeholder="Optional"
            onChange={(e) => change({ requests: e.target.value })}
          />
        </Field>
      </div>
      <Field
        label="Warn at (%)"
        hint="Up to three, e.g. 50, 80. An email goes out once per threshold per period."
      >
        <Input value={warn} placeholder="80" onChange={(e) => change({ warn: e.target.value })} />
      </Field>
      {forKey && (
        <Field
          label="Customer email (optional)"
          hint="Gets the same alerts as the admin, for this key only."
        >
          <Input
            type="email"
            value={contact}
            autoComplete="off"
            placeholder="billing@customer.com"
            onChange={(e) => change({ contact: e.target.value })}
          />
        </Field>
      )}
      <div className="flex items-start justify-between gap-4">
        <div>
          <div className="text-[13px] font-medium">Hard stop</div>
          <div className="text-[12px] text-text-muted">
            Refuse requests (429 <code className="font-mono">budget_exceeded</code>) once a limit is
            reached. Off: alerts only.
          </div>
        </div>
        <Switch checked={hardStop} onChange={(on) => change({ hardStop: on })} label="Hard stop" />
      </div>
      <div className="flex items-start justify-between gap-4">
        <div>
          <div className="text-[13px] font-medium">Enforced</div>
          <div className="text-[12px] text-text-muted">
            Pause to keep the settings without alerts or blocking.
          </div>
        </div>
        <Switch
          checked={enabled}
          onChange={(on) => change({ enabled: on })}
          label="Budget enforced"
        />
      </div>
    </div>
  );
}

export function BudgetEditor({ initial, forKey, onSave, onRemove }: BudgetFormProps) {
  const [draft, setDraft] = useState(() => toDraft(initial));
  const { busy, error, run } = useEditorRequests();
  return (
    <div className="space-y-4">
      <BudgetFields draft={draft} onDraft={setDraft} forKey={forKey} />
      {error && <div className="text-[12px] text-danger-text">{error}</div>}
      <div className="flex flex-wrap items-center gap-2 max-md:flex-col max-md:items-stretch">
        <Button
          variant="primary"
          size="sm"
          icon="save"
          loading={busy === "save"}
          onClick={() => void run("save", () => onSave(toBudget(draft, forKey)))}
        >
          Save budget
        </Button>
        {onRemove && initial && (
          <Button
            variant="ghost"
            size="sm"
            icon="delete"
            loading={busy === "remove"}
            className="md:ms-auto"
            onClick={() => void run("remove", onRemove)}
          >
            Remove budget
          </Button>
        )}
      </div>
    </div>
  );
}

/** Budget editor in a dialog (bottom sheet on mobile). */
export function BudgetDialog({
  title,
  unpriced,
  initial,
  forKey,
  onClose,
  onSave,
  onRemove,
}: BudgetFormProps & {
  title: string;
  unpriced?: string[];
  onClose: () => void;
}) {
  const [draft, setDraft] = useState(() => toDraft(initial));
  const requests = useEditorRequests();
  return (
    <Dialog
      open
      identity="budget"
      onClose={onClose}
      title={title}
      size="lg"
      description="Spend, token and request limits for one period."
      dismissible={!requests.busy}
      footer={
        <EditorFooter
          requests={requests}
          saveLabel="Save budget"
          removeLabel="Remove budget"
          onSave={() => onSave(toBudget(draft, forKey))}
          onRemove={onRemove}
          onClose={onClose}
        />
      }
    >
      {!!unpriced?.length && (
        <div className="mb-4">
          <UnpricedNote models={unpriced} />
        </div>
      )}
      <BudgetFields draft={draft} onDraft={setDraft} forKey={forKey} />
    </Dialog>
  );
}
