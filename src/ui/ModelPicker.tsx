"use client";

import {
  memo,
  useId,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
  type MouseEvent,
  type ReactNode,
} from "react";
import { Button } from "./Button";
import { cn } from "./cn";
import { Dialog } from "./Dialog";
import { SearchInput } from "./Field";
import { Icon } from "./Icon";
import {
  highlightLook,
  useHighlightInView,
  usePointerMoved,
  type Highlight,
} from "./listboxHighlight";
import { ListboxOption } from "./OptionRow";
import { ListMessage, NoMatches } from "./Panel";
import { ProviderLogo } from "./ProviderLogo";
import {
  buildPickerSections,
  moveActive,
  type PickerGroup,
  type PickerOption,
  type PickerSection,
} from "./modelPickerLogic";

const pressedByKey = (event: MouseEvent) => event.detail === 0;

/**
 * Single-model picker: a trigger showing the current model that opens a
 * searchable list grouped by provider (a centered dialog on md+, a bottom
 * sheet below). Type to filter by id or name; ↑/↓, Home/End and Enter work
 * from the search field. `recent` ids are listed first while not searching.
 */
export function ModelPicker({
  groups,
  value,
  onChange,
  recent = [],
  disabled,
  placeholder = "Select model",
  title = "Choose a model",
  className,
}: {
  groups: PickerGroup[];
  value: string | null;
  onChange: (id: string) => void;
  recent?: string[];
  disabled?: boolean;
  placeholder?: string;
  title?: string;
  className?: string;
}) {
  const [openedBy, setOpenedBy] = useState<Highlight["by"] | null>(null);
  const current = useMemo(() => {
    for (const g of groups) {
      const m = g.models.find((x) => x.id === value);
      if (m) return m;
    }
    return null;
  }, [groups, value]);

  return (
    <>
      <Button
        data-model-picker
        icon="unfold_more"
        aria-haspopup="dialog"
        aria-label={current ? `Model: ${current.name}` : placeholder}
        disabled={disabled}
        onClick={(event) => setOpenedBy(pressedByKey(event) ? "key" : "press")}
        className={cn("min-w-0 justify-between gap-1", className)}
      >
        <span className="min-w-0 truncate">{current?.name ?? placeholder}</span>
      </Button>
      {openedBy && (
        <PickerDialog
          groups={groups}
          value={value}
          recent={recent}
          title={title}
          openedBy={openedBy}
          onClose={() => setOpenedBy(null)}
          onPick={(id) => {
            setOpenedBy(null);
            onChange(id);
          }}
        />
      )}
    </>
  );
}

const optionKeyAt = ({ target }: { target: EventTarget }) =>
  target instanceof Element
    ? target.closest<HTMLElement>("[role=option]")?.dataset.value
    : undefined;

const optionId = (listId: string, key: string) => `${listId}-${encodeURIComponent(key)}`;

function PickerDialog({
  groups,
  value,
  recent,
  title,
  openedBy,
  onClose,
  onPick,
}: {
  groups: PickerGroup[];
  value: string | null;
  recent: string[];
  title: string;
  openedBy: Highlight["by"];
  onClose: () => void;
  onPick: (id: string) => void;
}) {
  const listId = useId();
  const listRef = useRef<HTMLDivElement>(null);
  const pointerMoved = usePointerMoved();
  const [query, setQuery] = useState("");
  const [highlight, setHighlight] = useState<Highlight>({ by: openedBy });
  const sections = useMemo(
    () => buildPickerSections(groups, query, recent),
    [groups, query, recent],
  );
  const options = useMemo(() => sections.flatMap((section) => section.models), [sections]);
  const searched = query.trim();
  const restingOption = searched ? options[0] : options.find((option) => option.id === value);
  const highlighted = options.find((option) => option.key === highlight.value) ?? restingOption;
  useHighlightInView(listRef, highlight);

  const handleKey = (event: KeyboardEvent) => {
    const from = highlighted ? options.indexOf(highlighted) : -1;
    const next = moveActive(event.key, from, options.length);
    if (next !== null) setHighlight({ value: options[next].key, by: "key" });
    else if (event.key === "Enter" && highlighted) onPick(highlighted.id);
    else return;
    event.preventDefault();
  };

  return (
    <Dialog
      open
      identity="model-picker"
      onClose={onClose}
      title={title}
      size="lg"
      showClose={false}
      className="h-[calc(var(--space-32)*20)]"
      footer={
        <Button variant="ghost" onClick={onClose}>
          Cancel
        </Button>
      }
    >
      <div className="sticky -top-(--space-12) z-10 -mx-(--space-24) -mt-(--space-12) bg-surface p-(--space-12)">
        <SearchInput
          data-autofocus
          role="combobox"
          aria-expanded={options.length > 0}
          aria-controls={options.length > 0 ? listId : undefined}
          aria-activedescendant={highlighted && optionId(listId, highlighted.key)}
          placeholder="Search models"
          value={query}
          onChange={(event) => {
            setQuery(event.target.value);
            setHighlight({ by: "key" });
          }}
          onKeyDown={handleKey}
        />
      </div>
      <div role="status" className="wrap-anywhere">
        {options.length === 0 &&
          (searched ? (
            <NoMatches query={searched} />
          ) : (
            <ListMessage>No models available.</ListMessage>
          ))}
      </div>
      {options.length > 0 && (
        <div
          ref={listRef}
          id={listId}
          role="listbox"
          tabIndex={-1}
          aria-label="Models"
          onMouseDown={(event) => event.preventDefault()}
          onPointerMove={(event) => {
            const key = optionKeyAt(event);
            if (!pointerMoved(event) || !key) return;
            if (key !== highlighted?.key || highlight.by !== "pointer")
              setHighlight({ value: key, by: "pointer" });
          }}
          onClick={(event) => {
            const key = optionKeyAt(event);
            const pressed = options.find((option) => option.key === key);
            if (pressed) onPick(pressed.id);
          }}
          className="-mx-(--space-12) outline-none [&_[role=option]]:scroll-mt-[calc(var(--cf-target)+var(--space-24)+var(--space-32))] [&_[role=option]]:scroll-mb-(--space-8)"
        >
          {sections.map((section) => (
            <Section key={section.key} section={section}>
              {section.models.map((option) => (
                <PickerRow
                  key={option.key}
                  id={optionId(listId, option.key)}
                  option={option}
                  namesProvider={!section.provider}
                  checked={option.id === value}
                  highlight={option === highlighted ? highlightLook(highlight) : undefined}
                />
              ))}
            </Section>
          ))}
        </div>
      )}
    </Dialog>
  );
}

function Section({ section, children }: { section: PickerSection; children: ReactNode }) {
  const labelId = useId();
  const { provider, title, total, models } = section;
  return (
    <div role="group" aria-labelledby={labelId} className="ui-list-group">
      <div
        id={labelId}
        className="flex items-center gap-(--space-8) px-(--gutter-list-header) pb-(--space-4) text-label-medium text-text-muted"
      >
        <span aria-hidden="true" className="flex shrink-0">
          {provider ? (
            <ProviderLogo
              providerId={provider.providerId}
              apiType={provider.apiType}
              name={title}
              size={16}
            />
          ) : (
            <Icon name="history" size={16} />
          )}
        </span>
        <span className="min-w-0 wrap-anywhere">
          {title} <span className="font-normal">{total}</span>
        </span>
      </div>
      {children}
      {total > models.length && (
        <div className="px-(--space-12) py-(--space-8) text-body-medium text-text-muted">
          {total - models.length} more, type to narrow
        </div>
      )}
    </div>
  );
}

const PickerRow = memo(function PickerRow({
  id,
  option,
  namesProvider,
  checked,
  highlight,
}: {
  id: string;
  option: PickerOption;
  namesProvider: boolean;
  checked: boolean;
  highlight?: "focus" | "hover";
}) {
  const provider = namesProvider && option.providerName;
  const modelId = option.detail !== option.name && option.detail;
  return (
    <ListboxOption
      id={id}
      data-value={option.key}
      checked={checked}
      highlight={highlight}
      detail={
        <>
          {provider}
          {provider && modelId && " · "}
          {modelId && <span className="font-mono">{modelId}</span>}
          {option.note && (
            <span className="flex items-start gap-(--space-4)">
              <Icon name="warning" size={16} className="text-warning-text" />
              <span className="min-w-0">{option.note}</span>
            </span>
          )}
        </>
      }
    >
      {option.name}
    </ListboxOption>
  );
});
