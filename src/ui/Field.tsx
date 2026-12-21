"use client";

import {
  Children,
  createContext,
  forwardRef,
  Fragment,
  isValidElement,
  useContext,
  useId,
  useState,
  type AriaAttributes,
  type InputHTMLAttributes,
  type ReactNode,
  type SelectHTMLAttributes,
  type TextareaHTMLAttributes,
} from "react";
import { guardActivation, guardKeyActivation } from "./activation";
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
        <Icon name="error" size={18} className="shrink-0 text-danger-text" />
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
      className={cn("items-start py-[var(--space-12)]", className)}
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
  SelectHTMLAttributes<HTMLSelectElement> & { loading?: boolean }
>(function Select({ className, children, disabled, loading, onClick, onKeyDown, ...rest }, ref) {
  const aria = useFieldAria(rest);
  const hasOptions = hasSelectOptions(children);
  const unavailable = Boolean(disabled || loading || !hasOptions);
  const options = loading ? (
    <option value="">Loading…</option>
  ) : hasOptions ? (
    children
  ) : (
    <option value="">Nothing to choose</option>
  );
  return (
    <FieldBox
      className={className}
      invalid={aria["aria-invalid"]}
      trailing={
        <Icon
          name={loading ? "progress_activity" : "expand_more"}
          size={18}
          className={cn(
            "pointer-events-none shrink-0",
            loading && "animate-spin motion-reduce:animate-none",
          )}
        />
      }
    >
      <select
        {...rest}
        {...aria}
        ref={ref}
        className="ui-field-slot appearance-none cursor-pointer disabled:cursor-default"
        disabled={unavailable}
        aria-disabled={unavailable || undefined}
        aria-busy={loading || undefined}
        onClick={guardActivation(onClick)}
        onKeyDown={guardKeyActivation(onKeyDown)}
      >
        {options}
      </select>
    </FieldBox>
  );
});

/** Search input with leading icon and optional shortcut hint. */
export const SearchInput = forwardRef<
  HTMLInputElement,
  InputHTMLAttributes<HTMLInputElement> & { shortcut?: string }
>(function SearchInput({ className, shortcut, ...rest }, ref) {
  return (
    <label
      className={cn(
        "flex h-9 min-w-0 items-center gap-2 rounded-lg max-md:h-10 bg-surface px-3 ring-1 ring-border focus-within:ring-accent-ring",
        className,
      )}
    >
      <Icon name="search" size={17} className="text-text-subtle" />
      <input
        ref={ref}
        className="h-full min-w-0 flex-1 self-stretch bg-transparent text-[13px] outline-none placeholder:text-text-subtle"
        {...rest}
      />
      {shortcut && <Kbd>{shortcut}</Kbd>}
    </label>
  );
});

export function Kbd({ children, className }: { children: ReactNode; className?: string }) {
  return (
    <kbd
      className={cn(
        "rounded bg-surface-2 px-1.5 font-mono text-[10px] leading-4 text-text-muted",
        className,
      )}
    >
      {children}
    </kbd>
  );
}
