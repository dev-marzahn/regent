"use client";

import { Checkbox, Field, Icon, IconButton, Input, Switch, Tag, Textarea } from "@/ui";
import { cn } from "@/ui/cn";
import { KIND, describe, kindOf, type Step, type StepStat } from "./steps";

export function StepCard({
  index,
  step: s,
  stat,
  count,
  onChange,
  onMove,
  onRemove,
}: {
  index: number;
  step: Step;
  stat: StepStat | null | undefined;
  count: number;
  onChange: (s: Step) => void;
  onMove: (d: number) => void;
  onRemove: () => void;
}) {
  const kind = kindOf(s);
  const on = s.enabled !== false;
  const set = (patch: Partial<Step>) => onChange({ ...s, ...patch });
  const canKeep = kind !== "redact";
  const canUnclosed = kind === "tag" || kind === "markers";
  return (
    <div
      className={cn(
        "space-y-3 rounded-2xl border border-border bg-surface p-4 shadow-soft",
        !on && "opacity-60",
      )}
    >
      <div className="grid grid-cols-[auto_auto_minmax(0,1fr)_auto_auto] items-center gap-x-3 gap-y-2 wide-pane:flex">
        <span className="flex size-6 shrink-0 items-center justify-center rounded-full bg-surface-2 text-[11px] font-medium">
          {index + 1}
        </span>
        <Icon name={KIND[kind].icon} size={18} className="shrink-0 text-accent" />
        <div className="min-w-0 flex-1">
          <div className="text-[13px] font-medium wrap-break-word">
            {s.label || KIND[kind].label}
          </div>
          <div className="truncate text-[12px] text-text-muted">{describe(s)}</div>
        </div>
        {on && stat && (
          <span className="col-start-3 row-start-2">
            <Tag
              tone={stat.replaced ? "success" : "neutral"}
              title={`${stat.matches} matched, ${stat.preserved} kept`}
            >
              {stat.replaced} in sample
            </Tag>
          </span>
        )}
        <Switch
          checked={on}
          label={`Step ${index + 1} enabled`}
          onChange={(v) => set({ enabled: v ? undefined : false })}
        />
        <span className="col-span-2 col-start-4 row-start-2 flex justify-self-end max-lg:gap-2">
          <IconButton
            icon="arrow_upward"
            label="Move up"
            disabled={index === 0}
            onClick={() => onMove(-1)}
          />
          <IconButton
            icon="arrow_downward"
            label="Move down"
            disabled={index === count - 1}
            onClick={() => onMove(1)}
          />
        </span>
        <IconButton icon="close" label="Remove step" disabled={count === 1} onClick={onRemove} />
      </div>
      <div className="flex flex-wrap items-end gap-3">
        {kind === "tag" && (
          <Field label="Tag name" className="w-48">
            <Input
              mono
              value={s.tag ?? ""}
              placeholder="internal_states"
              onChange={(e) => set({ tag: e.target.value })}
            />
          </Field>
        )}
        {kind === "markers" && (
          <>
            <Field label="Start marker" className="w-full grow wide-pane:w-56">
              <Input
                mono
                value={s.start ?? ""}
                placeholder="<!-- GFX_START -->"
                onChange={(e) => set({ start: e.target.value })}
              />
            </Field>
            <Field label="End marker" className="w-full grow wide-pane:w-56">
              <Input
                mono
                value={s.end ?? ""}
                placeholder="<!-- GFX_END -->"
                onChange={(e) => set({ end: e.target.value })}
              />
            </Field>
          </>
        )}
        {kind === "details" && (
          <Field label="Summary title contains" className="w-64">
            <Input
              value={s.title ?? ""}
              placeholder="Scene Plan"
              onChange={(e) => set({ title: e.target.value })}
            />
          </Field>
        )}
        {kind === "regex" && (
          <>
            <Field label="Find (regex or /regex/flags)" className="w-full">
              <Textarea
                mono
                spellCheck={false}
                value={s.regex}
                onChange={(e) => set({ regex: e.target.value })}
              />
            </Field>
            <Field label="Replace with" className="min-w-48 flex-1">
              <Input
                mono
                value={s.replacement}
                placeholder="nothing (remove)"
                onChange={(e) => set({ replacement: e.target.value })}
              />
            </Field>
          </>
        )}
        {kind === "redact" && (
          <p className="text-[12px] text-text-muted">
            Fixed patterns: sk-… and sk-ant-… keys, AWS access keys, GitHub tokens and JWTs become
            [redacted]. Put this step last so it also sees text other steps rewrote.
          </p>
        )}
        {canKeep && (
          <Field label="Keep the latest" className="w-48">
            <Input
              type="number"
              min={0}
              value={s.depth ?? ""}
              aria-invalid={s.depth == null}
              onChange={(e) =>
                set({
                  depth:
                    e.target.value === ""
                      ? null
                      : Math.max(0, Math.floor(Number(e.target.value) || 0)),
                })
              }
            />
          </Field>
        )}
        {canUnclosed && (
          <Checkbox
            className="min-h-(--control-m) text-body-medium text-text-muted"
            label="Also remove when the end is missing"
            checked={!!s.unclosed}
            onChange={(e) => set({ unclosed: e.target.checked || undefined })}
          />
        )}
      </div>
    </div>
  );
}
