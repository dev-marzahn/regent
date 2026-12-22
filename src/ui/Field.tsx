"use client";

import {
  Children,
  createContext,
  forwardRef,
  Fragment,
  isValidElement,
  useContext,
  useId,
  useImperativeHandle,
  useRef,
  useState,
  type AriaAttributes,
  type InputHTMLAttributes,
  type KeyboardEvent,
  type ReactNode,
  type SelectHTMLAttributes,
  type TextareaHTMLAttributes,
} from "react";
import { guardActivation, guardKeyActivation } from "./activation";
import { IconButton, ProgressArc } from "./Button";
import { cn } from "./cn";
import { Icon } from "./Icon";

type FieldAria = Pick<AriaAttributes, "aria-invalid" | "aria-describedby">;

const FieldContext = createContext<{ invalid: boolean; describedBy?: string }>({ invalid: false });

function useFieldAria(own: FieldAria): FieldAria {
  const { invalid, describedBy } = useContext(FieldContext);
  return {
    "aria-invalid": own["aria-invalid"] ?? (invalid || undefined),
    "aria-describedby": own["aria-describedby"] ?? describedBy,
  };
}

const isAriaInvalid = (value: AriaAttributes["aria-invalid"]) => value === true || value === "true";

function hasSelectOptions(children: ReactNode): boolean {
  return Children.toArray(children).some(
    (child) =>
      isValidElement<{ children?: ReactNode }>(child) &&
      (child.type === Fragment || child.type === "optgroup"
        ? hasSelectOptions(child.props.children)
        : true),
  );
}

function FieldBox({
  className,
  invalid,
  trailing,
  children,
}: {
  className?: string;
  invalid?: AriaAttributes["aria-invalid"];
  trailing?: ReactNode;
  children: ReactNode;
}) {
  return (
    <span className={cn(inputClass, className)}>
      {children}
      {isAriaInvalid(invalid) && (
        <Icon name="error" size={20} className="shrink-0 text-danger-text" />
      )}
      {trailing}
    </span>
  );
}

export function Field({
  label,
  hint,
  error,
  children,
  className,
}: {
  label: string;
  hint?: ReactNode;
  error?: ReactNode;
  children: ReactNode;
  className?: string;
}) {
  const supportId = useId();
  const support = error || hint;
  const [lastSupport, setLastSupport] = useState(support);
  if (support && support !== lastSupport) setLastSupport(support);
  const visibleSupport = support ?? lastSupport;
  return (
    <FieldContext value={{ invalid: Boolean(error), describedBy: support ? supportId : undefined }}>
      <div className={cn("ui-field grid min-w-0 content-start text-start", className)}>
        <label className="ui-field-control">
          <span className="ui-field-label">{label}</span>
          {children}
        </label>
        <span
          className="ui-field-support-wrap"
          data-open={support ? "" : undefined}
          aria-hidden={!support || undefined}
        >
          <span className="min-h-0 overflow-hidden">
            {visibleSupport && (
              <span
                id={support ? supportId : undefined}
                className="ui-field-support"
                data-error={error ? "" : undefined}
              >
                {visibleSupport}
              </span>
            )}
          </span>
        </span>
      </div>
    </FieldContext>
  );
}

export const inputClass = "ui-field-box ui-control ui-no-focus-ring";

export const Input = forwardRef<
  HTMLInputElement,
  InputHTMLAttributes<HTMLInputElement> & { mono?: boolean }
>(function Input({ className, mono, placeholder, ...rest }, ref) {
  const aria = useFieldAria(rest);
  return (
    <FieldBox className={className} invalid={aria["aria-invalid"]}>
      <input
        {...rest}
        {...aria}
        ref={ref}
        className={cn("ui-field-slot", mono && "font-mono")}
        placeholder={placeholder || " "}
      />
    </FieldBox>
  );
});

export const Textarea = forwardRef<
  HTMLTextAreaElement,
  TextareaHTMLAttributes<HTMLTextAreaElement> & { mono?: boolean }
>(function Textarea({ className, mono, placeholder, ...rest }, ref) {
  const aria = useFieldAria(rest);
  return (
    <FieldBox
      className={cn("items-start py-[var(--field-edge,var(--space-12))]", className)}
      invalid={aria["aria-invalid"]}
    >
      <textarea
        {...rest}
        {...aria}
        ref={ref}
        className={cn("ui-field-slot", mono && "font-mono")}
        placeholder={placeholder || " "}
      />
    </FieldBox>
  );
});

export const Select = forwardRef<
  HTMLSelectElement,
  SelectHTMLAttributes<HTMLSelectElement> & { loading?: boolean; placeholder?: string }
>(function Select(
  { className, children, disabled, loading, placeholder, onClick, onKeyDown, ...rest },
  ref,
) {
  const aria = useFieldAria(rest);
  const waiting = loading || !hasSelectOptions(children);
  const unavailable = Boolean(disabled || waiting);
  const options = waiting ? (
    <option value="">{loading ? "Loading options" : "Nothing to choose yet"}</option>
  ) : (
    <>
      {placeholder && (
        <option value="" hidden>
          {placeholder}
        </option>
      )}
      {children}
    </>
  );
  return (
    <FieldBox
      className={className}
      invalid={aria["aria-invalid"]}
      trailing={
        loading ? (
          <ProgressArc spinning />
        ) : (
          <Icon name="expand_more" size={20} className="pointer-events-none" />
        )
      }
    >
      <select
        {...rest}
        {...aria}
        ref={ref}
        className={cn(
          "ui-field-slot appearance-none cursor-pointer disabled:cursor-default",
          waiting && "whitespace-normal",
        )}
        disabled={unavailable}
        aria-disabled={unavailable || undefined}
        aria-busy={loading || undefined}
        data-waiting={(waiting && !disabled) || undefined}
        onClick={guardActivation(onClick)}
        onKeyDown={guardKeyActivation(onKeyDown)}
      >
        {options}
      </select>
    </FieldBox>
  );
});

function clearInput(input: HTMLInputElement) {
  const nativeValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value");
  nativeValue?.set?.call(input, "");
  input.dispatchEvent(new Event("input", { bubbles: true }));
}

type SearchInputProps = Omit<InputHTMLAttributes<HTMLInputElement>, "value"> & {
  value: string;
  shortcut?: "/";
};

export const SearchInput = forwardRef<HTMLInputElement, SearchInputProps>(function SearchInput(
  { className, shortcut, onKeyDown, ...rest },
  ref,
) {
  const inputRef = useRef<HTMLInputElement>(null);
  useImperativeHandle<HTMLInputElement | null, HTMLInputElement | null>(
    ref,
    () => inputRef.current,
  );
  const filled = rest.value !== "";
  const clearAndFocus = () => {
    if (!inputRef.current) return;
    clearInput(inputRef.current);
    inputRef.current.focus();
  };
  const handleKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    onKeyDown?.(event);
    if (event.key !== "Escape" || event.defaultPrevented) return;
    if (!filled) return event.currentTarget.blur();
    event.stopPropagation();
    clearInput(event.currentTarget);
  };
  return (
    <FieldBox
      className={cn("ui-search", className)}
      trailing={
        <>
          {shortcut && (
            <span
              className="ui-search-end ui-search-hint pointer-events-none"
              data-shown={!filled || undefined}
            >
              <Kbd>{shortcut}</Kbd>
            </span>
          )}
          <span className="ui-search-end" data-shown={filled || undefined}>
            <IconButton
              icon="close"
              label="Clear search"
              disabled={rest.disabled}
              onClick={clearAndFocus}
            />
          </span>
        </>
      }
    >
      <Icon name="search" size={20} className="pointer-events-none absolute start-4" />
      <input
        aria-label={rest.placeholder}
        aria-keyshortcuts={shortcut}
        {...rest}
        ref={inputRef}
        className="ui-field-slot"
        data-owns-escape={filled || undefined}
        onKeyDown={handleKeyDown}
      />
    </FieldBox>
  );
});

const KEY_CAPS = /\w+|\S/gu;
const MODIFIER_NAMES: Partial<Record<string, string>> = {
  "⌘": "Command",
  "⌃": "Control",
  "⌥": "Option",
  "⇧": "Shift",
};

export function Kbd({ children, className }: { children: string; className?: string }) {
  return (
    <span className={cn("inline-flex gap-1", className)}>
      {children.match(KEY_CAPS)?.map((key) => {
        const spoken = MODIFIER_NAMES[key];
        return (
          <kbd key={key} className={cn("ui-kbd", spoken && "font-sans")}>
            <span aria-hidden={spoken ? true : undefined}>{key}</span>
            {spoken && <span className="sr-only">{spoken}</span>}
          </kbd>
        );
      })}
    </span>
  );
}
