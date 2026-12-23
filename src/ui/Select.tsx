"use client";

import {
  useId,
  useImperativeHandle,
  useRef,
  useState,
  type AriaAttributes,
  type ChangeEventHandler,
  type KeyboardEvent,
  type ReactNode,
  type Ref,
} from "react";
import { createPortal } from "react-dom";
import { ProgressArc } from "./Button";
import { cn } from "./cn";
import { FieldBox, useFieldAria, useFieldName } from "./Field";
import { Icon } from "./Icon";
import type { Highlight } from "./listboxHighlight";
import { movedValue, openingValue, readOptions, typedValue } from "./selectOptions";
import { optionId, SelectMenu } from "./SelectMenu";

const OPENING_KEYS = new Set(["ArrowDown", "ArrowUp", "Enter", " "]);
const PICKING_KEYS = new Set(["Enter", " "]);
const NEW_WORD_AFTER_MS = 1000;

function useTypedWord() {
  const word = useRef({ letters: "", at: 0 });
  return ({ key, timeStamp }: KeyboardEvent) => {
    const { letters, at } = word.current;
    const started = timeStamp - at < NEW_WORD_AFTER_MS ? letters : "";
    if (key.length !== 1 || (key === " " && !started)) return null;
    word.current = { letters: started + key.toLowerCase(), at: timeStamp };
    return word.current.letters;
  };
}

function pickNatively(select: HTMLSelectElement, value: string) {
  if (select.value === value) return;
  select.value = value;
  select.dispatchEvent(new Event("change", { bubbles: true }));
}

type SelectProps = AriaAttributes & {
  ref?: Ref<HTMLSelectElement>;
  id?: string;
  title?: string;
  className?: string;
  name?: string;
  value: string | number;
  onChange: ChangeEventHandler<HTMLSelectElement>;
  required?: boolean;
  disabled?: boolean;
  loading?: boolean;
  busy?: boolean;
  placeholder?: string;
  children?: ReactNode;
};

export function Select({
  ref,
  id,
  title,
  className,
  name,
  value,
  onChange,
  required,
  disabled,
  loading = false,
  busy = false,
  placeholder,
  children,
  "aria-required": announcedRequired = required,
  ...ownAria
}: SelectProps) {
  const menuId = useId();
  const boxRef = useRef<HTMLSpanElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const selectRef = useRef<HTMLSelectElement>(null);
  useImperativeHandle<HTMLSelectElement | null, HTMLSelectElement | null>(
    ref,
    () => selectRef.current,
  );
  const aria = useFieldAria(ownAria);
  const fieldName = useFieldName(ownAria);
  const typedWord = useTypedWord();
  const [highlight, setHighlight] = useState<Highlight | null>(null);

  const options = readOptions(children);
  const pickable = options.filter((option) => !option.disabled);
  const withoutOptions = loading || options.length === 0;
  const working = loading || busy;
  const waiting = withoutOptions || busy;
  const unavailable = Boolean(disabled || waiting);
  const chosen =
    options.find((option) => option.value === String(value)) ??
    (placeholder ? undefined : pickable[0]);
  if (highlight && unavailable) setHighlight(null);
  else if (highlight && !pickable.some((option) => option.value === highlight.value)) {
    const fallback = openingValue(pickable, chosen);
    if (fallback !== highlight.value) setHighlight({ ...highlight, value: fallback });
  }
  const waitingText = loading ? "Loading options" : "Nothing to choose yet";

  const close = () => setHighlight(null);
  const pick = (picked?: string) => {
    close();
    if (selectRef.current && picked !== undefined) pickNatively(selectRef.current, picked);
  };
  const toggle = () => {
    if (highlight || unavailable) return close();
    setHighlight({ value: openingValue(pickable, chosen), by: "press" });
  };

  const valueAfterKey = (select: HTMLSelectElement, event: KeyboardEvent) => {
    const from = highlight ? highlight.value : openingValue(pickable, chosen, event.key);
    const typed = typedWord(event);
    if (typed) return typedValue(pickable, select, typed, from) ?? from;
    if (highlight) return movedValue(pickable, event.key, from);
    return OPENING_KEYS.has(event.key) ? from : undefined;
  };
  const handleKey = (event: KeyboardEvent) => {
    const select = selectRef.current;
    if (!select || unavailable || event.metaKey || event.ctrlKey || event.altKey) return;
    const next = valueAfterKey(select, event);
    if (next !== undefined) setHighlight({ value: next, by: "key" });
    else if (highlight && PICKING_KEYS.has(event.key)) pick(highlight.value);
    else return;
    event.preventDefault();
    event.stopPropagation();
  };

  return (
    <FieldBox
      ref={boxRef}
      className={className}
      invalid={aria["aria-invalid"]}
      busy={busy && !withoutOptions && !disabled}
      trailing={working ? <ProgressArc spinning /> : <Icon name="expand_more" size={20} />}
    >
      <button
        {...ownAria}
        {...aria}
        {...fieldName}
        ref={triggerRef}
        type="button"
        tabIndex={0}
        role="combobox"
        id={id}
        title={title}
        className={cn("ui-field-slot ui-select-trigger", !withoutOptions && chosen && "truncate")}
        disabled={disabled}
        aria-required={announcedRequired}
        aria-disabled={unavailable || undefined}
        aria-busy={working || undefined}
        aria-haspopup="listbox"
        aria-expanded={highlight !== null}
        aria-controls={highlight ? menuId : undefined}
        aria-activedescendant={highlight ? optionId(menuId, options, highlight.value) : undefined}
        data-waiting={(waiting && !disabled) || undefined}
        data-unset={(!waiting && !chosen) || undefined}
        onClick={toggle}
        onKeyDown={handleKey}
      >
        {withoutOptions ? waitingText : (chosen?.content ?? placeholder)}
      </button>
      <select
        {...fieldName}
        ref={selectRef}
        className="ui-select-native"
        tabIndex={-1}
        aria-hidden
        name={name}
        value={value}
        onChange={onChange}
        onKeyDown={handleKey}
        required={required}
        disabled={unavailable}
      >
        {placeholder && (
          <option value="" hidden>
            {placeholder}
          </option>
        )}
        {children}
      </select>
      {highlight &&
        createPortal(
          <SelectMenu
            {...fieldName}
            id={menuId}
            options={options}
            chosen={chosen?.value}
            highlight={highlight}
            onHighlight={setHighlight}
            onPick={pick}
            onClose={close}
            anchorRef={boxRef}
            triggerRef={triggerRef}
          />,
          document.body,
        )}
    </FieldBox>
  );
}
