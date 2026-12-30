"use client";

import {
  AddButton,
  Button,
  EmptyState,
  LinkedPanel,
  ProviderLogo,
  SectionTitle,
  Sentence,
  StatGrid,
  StatusLabel,
  Tag,
  cn,
} from "@/ui";
import { KIND_LABEL, type ProviderEntry } from "../model";
import type { Totals } from "./totals";

const SUMMARY_ALL_CLEAR =
  "<b>{providers} {providers|provider|providers}</b> and <b>{accounts} healthy {accounts|account|accounts}</b> in rotation · all clear.";
const SUMMARY_WITH_FAILING =
  "<b>{providers} {providers|provider|providers}</b> and <b>{accounts} healthy {accounts|account|accounts}</b> in rotation · <alert>{failing} {failing|needs|need} attention</alert>.";

/** Detail pane when nothing is selected: headline, KPIs, problems, then everything live. */
export function ProviderOverview({
  totals,
  attention,
  live,
  testing,
  onTest,
  onSelect,
  onConnect,
  hrefFor,
}: {
  totals: Totals;
  attention: ProviderEntry[];
  live: ProviderEntry[];
  testing: string | null;
  onTest: (id: string) => void;
  onSelect: (id: string) => void;
  onConnect: () => void;
  hrefFor: (id: string) => string;
}) {
  return (
    <div className="mx-auto max-w-4xl px-6 py-10 lg:px-8">
      <h1 className="font-display text-4xl tracking-tight">Routing overview</h1>
      <p className="mt-2 text-text-muted">
        <Sentence
          text={totals.failing ? SUMMARY_WITH_FAILING : SUMMARY_ALL_CLEAR}
          values={{ providers: totals.live, accounts: totals.healthy, failing: totals.failing }}
          marks={{
            b: (text) => <b className="text-text">{text}</b>,
            alert: (text) => <span className="text-danger-text">{text}</span>,
          }}
        />
      </p>

      <StatGrid
        className="mt-8"
        items={[
          { label: "Live providers", value: totals.live, sub: `of ${totals.available} available` },
          { label: "Accounts", value: totals.accounts, sub: `${totals.healthy} healthy` },
          {
            label: "Failing",
            value: totals.failing,
            tone: "danger",
            sub: totals.failing ? "see below" : "nothing to fix",
          },
          { label: "Free, no-auth", value: totals.free, sub: "always ready" },
        ]}
      />

      {attention.length > 0 && (
        <section className="mt-10">
          <SectionTitle icon="error" title="Needs attention" tone="danger" />
          <div className="mt-3 grid grid-cols-1 gap-3 wide-pane:grid-cols-2">
            {attention.map((p) => (
              <div
                key={p.id}
                className="flex min-w-0 gap-4 rounded-2xl border border-danger-border bg-danger-soft p-4"
              >
                <ProviderLogo providerId={p.id} src={p.iconSrc} name={p.name} size="row" />
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-x-2">
                    <span className="max-w-max grow basis-24 truncate font-semibold">{p.name}</span>
                    <Tag tone="solid-danger" mono>
                      {p.stats.errorCode || "ERR"}
                    </Tag>
                    {p.stats.errorTime && (
                      <span className="shrink-0 text-xs text-text-muted">{p.stats.errorTime}</span>
                    )}
                  </div>
                  <p className="mt-0.5 text-[13px] text-text-muted">
                    {p.stats.error} of {p.stats.total} accounts failing
                  </p>
                  <div className="mt-3 flex flex-wrap gap-2">
                    <Button
                      variant="inverse"
                      loading={testing === p.id}
                      onClick={() => onTest(p.id)}
                    >
                      Re-test
                    </Button>
                    <Button onClick={() => onSelect(p.id)}>Inspect accounts</Button>
                  </div>
                </div>
              </div>
            ))}
          </div>
        </section>
      )}

      <section className="mt-10">
        <SectionTitle icon="bolt" title="Live" count={live.length} />
        {live.length === 0 ? (
          <EmptyState
            variant="empty"
            title="Nothing is routing yet"
            action={<AddButton onClick={onConnect}>Connect a provider</AddButton>}
          >
            Connect a provider to start.
          </EmptyState>
        ) : (
          <div className="mt-3 grid grid-cols-1 gap-3 wide-pane:grid-cols-2 xl:wide-pane:grid-cols-3">
            {live.map((p) => {
              const total = Math.max(p.stats.total, 1);
              return (
                <LinkedPanel
                  key={p.id}
                  href={hrefFor(p.id)}
                  onNavigate={(navigation) => {
                    navigation.preventDefault();
                    onSelect(p.id);
                  }}
                  prefetch={false}
                  className={cn("p-4", p.status === "paused" && "opacity-55")}
                >
                  <div className="flex items-center gap-3">
                    <ProviderLogo providerId={p.id} src={p.iconSrc} name={p.name} size="row" />
                    <div className="min-w-0 flex-1">
                      <div className="truncate font-semibold">{p.name}</div>
                      <StatusLabel status={p.status} />
                    </div>
                    {!p.noAuth && (
                      <span className="text-xs tabular-nums text-text-muted">
                        {p.stats.connected}/{p.stats.total}
                      </span>
                    )}
                  </div>
                  {p.noAuth ? (
                    <div className="mt-3 text-xs text-text-muted">
                      {KIND_LABEL[p.kind]} · no account needed
                    </div>
                  ) : (
                    <div className="mt-3 flex h-1.5 overflow-hidden rounded-full bg-surface-2">
                      <div
                        className="bg-success transition-[width] duration-500"
                        style={{ width: `${(p.stats.connected / total) * 100}%` }}
                      />
                      <div
                        className="bg-danger transition-[width] duration-500"
                        style={{ width: `${(p.stats.error / total) * 100}%` }}
                      />
                    </div>
                  )}
                </LinkedPanel>
              );
            })}
          </div>
        )}
      </section>
    </div>
  );
}
