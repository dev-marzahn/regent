"use client";

import {
  createContext,
  forwardRef,
  useContext,
  useId,
  useImperativeHandle,
  useRef,
  useState,
  type AriaAttributes,
  type InputHTMLAttributes,
  type KeyboardEvent,
  type ReactNode,
  type Ref,
  type TextareaHTMLAttributes,
} from "react";
import { IconButton } from "./Button";
import { cn } from "./cn";
import { Icon } from "./Icon";

type FieldAria = Pick<AriaAttributes, "aria-invalid" | "aria-describedby">;
type FieldName = Pick<AriaAttributes, "aria-label" | "aria-labelledby">;

export const FieldContext = createContext<{
  invalid: boolean;
  size: "s" | "m";
  labelId?: string;
  describedBy?: string;
}>({
  invalid: false,
  size: "s",
});

export function useFieldName(own: FieldName): FieldName {
  const { labelId } = useContext(FieldContext);
  return {
    "aria-label": own["aria-label"],
    "aria-labelledby": own["aria-labelledby"] ?? (own["aria-label"] ? undefined : labelId),
  };
}

export function useFieldAria(own: FieldAria): FieldAria {
  const { invalid, describedBy } = useContext(FieldContext);
  return {
    "aria-invalid": own["aria-invalid"] ?? (invalid || undefined),
    "aria-describedby": own["aria-describedby"] ?? describedBy,
  };
}

const isAriaInvalid = (value: AriaAttributes["aria-invalid"]) => value === true || value === "true";

export function FieldIcon({ name, className }: { name: string; className?: string }) {
  const { size } = useContext(FieldContext);
  return <Icon name={name} size={size === "m" ? 24 : 20} className={className} />;
}

export function FieldBox({
  ref,
  className,
  invalid,
  busy = false,
  trailing,
  children,
}: {
  ref?: Ref<HTMLSpanElement>;
  className?: string;
  invalid?: AriaAttributes["aria-invalid"];
  busy?: boolean;
  trailing?: ReactNode;
  children: ReactNode;
}) {
  return (
    <span ref={ref} className={cn(inputClass, className)} data-busy={busy || undefined}>
      {children}
      {isAriaInvalid(invalid) && <FieldIcon name="error" className="text-danger-text" />}
      {trailing}
    </span>
  );
}

export function Field({
  label,
  labelAbove = false,
  hint,
  error,
  children,
  className,
}: {
  label: string;
  labelAbove?: boolean;
  hint?: ReactNode;
  error?: ReactNode;
  children: ReactNode;
  className?: string;
}) {
  const labelId = useId();
  const supportId = useId();
  const support = error || hint;
  const [lastSupport, setLastSupport] = useState(support);
  if (support && support !== lastSupport) setLastSupport(support);
  const visibleSupport = support ?? lastSupport;
  return (
    <FieldContext
      value={{
        invalid: Boolean(error),
        size: labelAbove ? "s" : "m",
        labelId,
        describedBy: support ? supportId : undefined,
      }}
    >
      <div className={cn("ui-field grid min-w-0 content-start text-start", className)}>
        <label className={labelAbove ? "grid" : "ui-field-control"}>
          <span id={labelId} className="ui-field-label">
            {label}
          </span>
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
  const fieldName = useFieldName(rest);
  return (
    <FieldBox className={className} invalid={aria["aria-invalid"]}>
      <input
        {...rest}
        {...aria}
        {...fieldName}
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
  const fieldName = useFieldName(rest);
  return (
    <FieldBox
      className={cn("items-start py-[var(--field-edge,var(--space-12))]", className)}
      invalid={aria["aria-invalid"]}
    >
      <textarea
        {...rest}
        {...aria}
        {...fieldName}
        ref={ref}
        className={cn("ui-field-slot", mono && "font-mono")}
        placeholder={placeholder || " "}
      />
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
              size="xs"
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
    <span dir="ltr" className={cn("inline-flex gap-1", className)}>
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
