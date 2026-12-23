"use client";

import { useRef, useState } from "react";
import {
  Button,
  Eyebrow,
  Field,
  Icon,
  IconButton,
  Input,
  MenuItem,
  MenuLabel,
  MenuSeparator,
  Popover,
  Tag,
} from "@/ui";
import { ConfirmDialog } from "@/ui";
import { Preview } from "./Preview";
import { StepCard } from "./StepCard";
import {
  KIND,
  KIND_ORDER,
  blankStep,
  compact,
  timeAgo,
  type Pipeline,
  type Step,
  type StepStat,
} from "./steps";
import type { PipelinesApi } from "./usePipelines";

const VALID_NAME = /^[a-zA-Z0-9_-]{1,64}$/;

export function PipelineDetail({
  pipeline: p,
  api,
  onRename,
  onDelete,
  onDuplicate,
}: {
  pipeline: Pipeline;
  api: PipelinesApi;
  onRename: (name: string) => void;
  onDelete: () => void;
  onDuplicate: () => void;
}) {
  const [name, setName] = useState(p.name);
  const [stats, setStats] = useState<(StepStat | null)[]>([]);
  const [confirm, setConfirm] = useState(false);
  const [menu, setMenu] = useState(false);
  const menuRef = useRef<HTMLButtonElement>(null);
  const [adding, setAdding] = useState(false);
  const [attaching, setAttaching] = useState(false);
  const addRef = useRef<HTMLButtonElement>(null);
  const attachRef = useRef<HTMLButtonElement>(null);
  const u = api.usage[p.name];
  const attach = { keys: p.attach?.keys ?? [], combos: p.attach?.combos ?? [] };
  const others = (api.pipelines ?? []).filter((x) => x !== p);
  const nameProblem = !VALID_NAME.test(name)
    ? "1–64 letters, numbers, - and _"
    : others.some((x) => x.name === name)
      ? "Another pipeline has that name"
      : null;

  const set = (patch: Partial<Pipeline>) => api.update(p.name, { ...p, ...patch });
  const setRules = (rules: Step[]) => set({ rules });
  const setAttach = (next: typeof attach) =>
    set({ attach: next.keys.length || next.combos.length ? next : undefined });
  const move = (i: number, d: number) => {
    const rules = [...p.rules];
    [rules[i], rules[i + d]] = [rules[i + d], rules[i]];
    setRules(rules);
  };
  const keyName = (id: string) => api.keys.find((k) => k.id === id)?.name ?? "Deleted key";

  return (
    <div className="mx-auto max-w-3xl space-y-7 px-4 py-6 [font-variant-ligatures:none] md:px-8 md:py-8">
      <header className="space-y-3">
        <div className="flex items-end gap-3">
          <Field
            label="Name"
            error={name !== p.name ? nameProblem : null}
            className="min-w-0 flex-1"
          >
            <Input
              mono
              value={name}
              onChange={(e) => setName(e.target.value)}
              onBlur={() => (name !== p.name && !nameProblem ? onRename(name) : setName(p.name))}
              onKeyDown={(e) => e.key === "Enter" && (e.target as HTMLInputElement).blur()}
            />
          </Field>
          <IconButton
            ref={menuRef}
            icon="more_horiz"
            label="More"
            variant="secondary"
            size="md"
            onClick={() => setMenu(true)}
          />
          <Popover
            open={menu}
            onClose={() => setMenu(false)}
            anchorRef={menuRef}
            side="bottom-end"
            className="w-44 py-1"
          >
            <MenuItem
              icon="content_copy"
              onClick={() => {
                setMenu(false);
                onDuplicate();
              }}
            >
              Duplicate
            </MenuItem>
            <MenuSeparator />
            <MenuItem
              icon="delete"
              danger
              onClick={() => {
                setMenu(false);
                setConfirm(true);
              }}
            >
              Delete
            </MenuItem>
          </Popover>
        </div>
        <p className="text-[12px] text-text-subtle">
          {u
            ? `${compact(u.requests)} requests · ${compact(u.charsRemoved)} characters removed · last used ${timeAgo(u.lastUsed)} (since restart)`
            : "Not used since the server started"}
        </p>
        <Input
          value={p.description ?? ""}
          placeholder="What is this pipeline for? (optional)"
          maxLength={500}
          onChange={(e) => set({ description: e.target.value || undefined })}
        />
      </header>

      {api.error && (
        <p
          role="alert"
          className="flex items-start gap-1.5 rounded-lg bg-danger-soft px-3 py-2 text-[12px] text-danger-text"
        >
          <Icon name="error" size={14} className="mt-px shrink-0" />
          {api.error}
        </p>
      )}

      <section className="space-y-2">
        <Eyebrow>Runs for</Eyebrow>
        <div className="flex flex-wrap items-center gap-2">
          {attach.keys.map((id) => (
            <Tag key={id} tone="accent">
              <Icon name="key" size={13} />
              {keyName(id)}
              <button
                type="button"
                aria-label={`Detach ${keyName(id)}`}
                onClick={() => setAttach({ ...attach, keys: attach.keys.filter((k) => k !== id) })}
              >
                <Icon name="close" size={12} />
              </button>
            </Tag>
          ))}
          {attach.combos.map((c) => (
            <Tag key={c} tone="accent">
              <Icon name="layers" size={13} />
              {c}
              <button
                type="button"
                aria-label={`Detach ${c}`}
                onClick={() =>
                  setAttach({ ...attach, combos: attach.combos.filter((x) => x !== c) })
                }
              >
                <Icon name="close" size={12} />
              </button>
            </Tag>
          ))}
          <Tag title="Clients can also pick this pipeline per request with this header">
            <Icon name="http" size={13} />
            <span className="font-mono tabular-nums">X-Regent-Pipeline: {p.name}</span>
          </Tag>
          <Button
            ref={attachRef}
            size="sm"
            variant="ghost"
            icon="add"
            onClick={() => setAttaching(true)}
          >
            Attach to key or combo
          </Button>
          <Popover
            open={attaching}
            onClose={() => setAttaching(false)}
            anchorRef={attachRef}
            side="bottom-start"
            className="max-h-80 w-64 overflow-y-auto py-1"
          >
            <MenuLabel>API keys</MenuLabel>
            {api.keys
              .filter((k) => !attach.keys.includes(k.id))
              .map((k) => (
                <MenuItem
                  key={k.id}
                  icon="key"
                  onClick={() => {
                    setAttach({ ...attach, keys: [...attach.keys, k.id] });
                    setAttaching(false);
                  }}
                >
                  {k.name}
                </MenuItem>
              ))}
            {!api.keys.some((k) => !attach.keys.includes(k.id)) && (
              <p className="px-3 py-1 text-[12px] text-text-subtle">No more keys</p>
            )}
            <MenuSeparator />
            <MenuLabel>Combos</MenuLabel>
            {api.combos
              .filter((c) => !attach.combos.includes(c.name))
              .map((c) => (
                <MenuItem
                  key={c.name}
                  icon="layers"
                  onClick={() => {
                    setAttach({ ...attach, combos: [...attach.combos, c.name] });
                    setAttaching(false);
                  }}
                >
                  <span className="font-mono">{c.name}</span>
                </MenuItem>
              ))}
            {!api.combos.some((c) => !attach.combos.includes(c.name)) && (
              <p className="px-3 py-1 text-[12px] text-text-subtle">No more combos</p>
            )}
          </Popover>
        </div>
      </section>

      <section className="space-y-2">
        <Eyebrow>Steps · run top to bottom on message text and tool results</Eyebrow>
        <ol className="space-y-2">
          {p.rules.map((s, i) => (
            <li key={i}>
              <StepCard
                index={i}
                step={s}
                stat={stats[i]}
                count={p.rules.length}
                onChange={(next) => setRules(p.rules.map((x, j) => (j === i ? next : x)))}
                onMove={(d) => move(i, d)}
                onRemove={() => setRules(p.rules.filter((_, j) => j !== i))}
              />
            </li>
          ))}
        </ol>
        <p className="text-[11px] text-text-subtle">
          “Keep the latest” counts matches across the whole request, oldest first: 1 leaves the
          newest one, 0 removes them all.
        </p>
        <Button
          ref={addRef}
          size="sm"
          variant="secondary"
          icon="add"
          disabled={p.rules.length >= 50}
          onClick={() => setAdding(true)}
        >
          Add step
        </Button>
        <Popover
          open={adding}
          onClose={() => setAdding(false)}
          anchorRef={addRef}
          side="bottom-start"
          className="w-80 py-1"
        >
          {KIND_ORDER.map((k) => (
            <MenuItem
              key={k}
              icon={KIND[k].icon}
              detail={KIND[k].blurb}
              onClick={() => {
                setRules([...p.rules, blankStep(k)]);
                setAdding(false);
              }}
            >
              {KIND[k].label}
            </MenuItem>
          ))}
        </Popover>
      </section>

      <Preview pipeline={p} onStats={setStats} />

      <ConfirmDialog
        open={confirm}
        onClose={() => setConfirm(false)}
        onConfirm={() => {
          setConfirm(false);
          onDelete();
        }}
        title="Delete pipeline"
        message={`Delete ${p.name}? Clients that send it in the header will get an error once you save.`}
        confirmText="Delete"
      />
    </div>
  );
}
