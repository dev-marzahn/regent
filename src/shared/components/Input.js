"use client";

import { useId } from "react";
import { cn } from "@/ui/cn";

export default function Input({
  label,
  type = "text",
  placeholder,
  value,
  onChange,
  error,
  hint,
  icon,
  disabled = false,
  required = false,
  className,
  inputClassName,
  ...props
}) {
  const autoId = useId();
  const id = props.id ?? autoId;
  return (
    <div className={cn("flex flex-col gap-1.5", className)}>
      {label && (
        <label htmlFor={id} className="text-xs font-medium text-text">
          {label}
          {required && <span className="ms-0.5 text-danger-text">*</span>}
        </label>
      )}
      <div className="relative">
        {icon && (
          <span className="material-symbols-outlined pointer-events-none absolute start-3 top-1/2 -translate-y-1/2 text-text-subtle" style={{ fontSize: 17 }}>
            {icon}
          </span>
        )}
        <input
          id={id}
          type={type}
          placeholder={placeholder}
          value={value}
          onChange={onChange}
          disabled={disabled}
          aria-invalid={!!error || undefined}
          className={cn(
            "min-h-(--control-s) w-full rounded-lg border border-border-strong bg-container-high px-3 text-body-large text-text outline-none transition-colors dark:border-border",
            "placeholder:text-text-subtle focus:border-accent focus:shadow-focus disabled:cursor-not-allowed disabled:opacity-50",
            icon && "ps-9",
            error && "border-danger focus:border-danger dark:border-danger",
            inputClassName,
          )}
          {...props}
        />
      </div>
      {error ? (
        <p className="text-[11px] text-danger-text">{error}</p>
      ) : hint ? (
        <p className="text-[11px] text-text-muted">{hint}</p>
      ) : null}
    </div>
  );
}
