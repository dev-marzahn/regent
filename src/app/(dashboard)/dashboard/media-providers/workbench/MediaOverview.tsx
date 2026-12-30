"use client";

import {
  AddButton,
  Button,
  EmptyState,
  Icon,
  LinkedPanel,
  Panel,
  ProviderLogo,
  StatGrid,
  StatusLabel,
  Tag,
  needsAttention,
} from "@/ui";
import { isLive, type MediaCombo, type MediaEntry, type MediaKind } from "./model";

type Opened = { provider: string | null; combo: string | null };

/** Nothing selected: how this media kind is set up, problems first. */
export function MediaOverview({
  kind,
  providers,
  combos,
  onSelect,
  hrefFor,
  onCreateCombo,
}: {
  kind: MediaKind;
  providers: MediaEntry[];
  combos: MediaCombo[];
  onSelect: (opened: Opened) => void;
  hrefFor: (opened: Opened) => string;
  onCreateCombo: () => void;
}) {
  const linkTo = (opened: Opened) => ({
    href: hrefFor(opened),
    onNavigate: (navigation: { preventDefault: () => void }) => {
      navigation.preventDefault();
      onSelect(opened);
    },
  });
  const failing = providers.filter((p) => needsAttention(p.status));
  const live = providers.filter((p) => isLive(p) && !needsAttention(p.status));
  const accounts = providers.reduce((n, p) => n + p.stats.total, 0);
  const free = providers.filter((p) => p.noAuth).length;

  return (
    <div className="mx-auto max-w-4xl px-4 py-6 sm:px-6 sm:py-8 lg:px-8">
      <div className="flex items-center gap-2 text-xs text-text-muted">
        <Icon name={kind.icon} size={16} />
        <Tag mono>{kind.endpoint.method}</Tag>
        <span className="min-w-0 truncate font-mono">{kind.endpoint.path}</span>
      </div>
      <h1 className="mt-2 font-display text-3xl tracking-tight">{kind.label}</h1>
      <p className="mt-2 text-text-muted">
        {live.length > 0 ? (
          <>
            <b className="font-semibold text-text">
              {live.length} provider{live.length === 1 ? "" : "s"}
            </b>{" "}
            ready to serve {kind.label.toLowerCase()} requests
            {failing.length > 0 && (
              <>
                {" "}
                · <span className="text-danger-text">{failing.length} need attention</span>
              </>
            )}
            .
          </>
        ) : (
          <>Nothing is connected yet. Pick a provider on the left and add a key to start.</>
        )}
      </p>

      <StatGrid
        className="mt-6"
        items={[
          { label: "Healthy", value: live.length, sub: `of ${providers.length} providers` },
          { label: "Accounts", value: accounts },
          { label: "Failing", value: failing.length, tone: "danger" },
          kind.combos
            ? { label: "Combos", value: combos.length }
            : { label: "Free, no key", value: free },
        ]}
      />

      {failing.length > 0 && (
        <section className="mt-8">
          <h2 className="mb-3 text-sm font-semibold text-danger-text">Needs attention</h2>
          <div className="space-y-2">
            {failing.map((p) => (
              <Panel
                key={p.id}
                className="flex items-center gap-3 border-danger-border bg-danger-soft p-3"
              >
                <ProviderLogo providerId={p.id} src={p.iconSrc} name={p.name} size="row" />
                <div className="min-w-0 flex-1">
                  <div className="truncate text-[13px] font-medium">{p.name}</div>
                  <div className="truncate text-[11px] text-danger-text">
                    {p.stats.lastError || `${p.stats.error} failing account(s)`}
                  </div>
                </div>
                <Button
                  onClick={() => onSelect({ provider: p.id, combo: null })}
                  trailingIcon="arrow_forward"
                >
                  Inspect
                </Button>
              </Panel>
            ))}
          </div>
        </section>
      )}

      {kind.combos && (
        <section className="mt-8">
          <div className="mb-3 flex items-center gap-2">
            <h2 className="text-sm font-semibold">Combos</h2>
            <span className="text-xs text-text-subtle">{combos.length}</span>
            {combos.length > 0 && (
              <Button className="ms-auto" icon="add" onClick={onCreateCombo}>
                New combo
              </Button>
            )}
          </div>
          {combos.length === 0 ? (
            <EmptyState
              variant="empty"
              icon="layers"
              title="No combos yet"
              action={<AddButton onClick={onCreateCombo}>New combo</AddButton>}
            >
              A combo tries several {kind.short.toLowerCase()} providers in order (or rotates them)
              under one model name.
            </EmptyState>
          ) : (
            <div className="grid grid-cols-1 gap-2 wide-pane:grid-cols-2">
              {combos.map((c) => (
                <LinkedPanel
                  key={c.id}
                  {...linkTo({ provider: null, combo: c.id })}
                  prefetch={false}
                  className="p-3"
                >
                  <div className="flex items-center gap-3">
                    <Icon name="layers" size={20} className="text-accent" />
                    <span className="min-w-0 flex-1 truncate font-mono text-[13px]">{c.name}</span>
                    <span className="text-[11px] text-text-muted">
                      {c.models.length} provider{c.models.length === 1 ? "" : "s"}
                    </span>
                  </div>
                </LinkedPanel>
              ))}
            </div>
          )}
        </section>
      )}

      {live.length > 0 && (
        <section className="mt-8">
          <h2 className="mb-3 text-sm font-semibold">Healthy</h2>
          <div className="grid grid-cols-1 gap-2 wide-pane:grid-cols-2">
            {live.map((p) => (
              <LinkedPanel
                key={p.id}
                {...linkTo({ provider: p.id, combo: null })}
                prefetch={false}
                className="p-3"
              >
                <div className="flex items-center gap-3">
                  <ProviderLogo providerId={p.id} src={p.iconSrc} name={p.name} size="row" />
                  <div className="min-w-0 flex-1">
                    <div className="truncate text-[13px] font-medium">{p.name}</div>
                    <StatusLabel status={p.status} />
                  </div>
                  {p.stats.total > 0 && (
                    <span className="text-[11px] tabular-nums text-text-muted">
                      {p.stats.connected}/{p.stats.total}
                    </span>
                  )}
                </div>
              </LinkedPanel>
            ))}
          </div>
        </section>
      )}
    </div>
  );
}
