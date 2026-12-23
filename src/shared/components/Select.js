"use client";

import { useId } from "react";
import { cn } from "@/ui/cn";
import { Select as MenuSelect } from "@/ui/Select";

export default function Select({
  label,
  options = [],
  value,
  onChange,
  placeholder = "Select an option",
  error,
  hint,
  disabled = false,
  required = false,
  className,
  selectClassName,
  ...props
}) {
  const autoId = useId();
  const id = props.id ?? autoId;
  const labelId = useId();
  return (
    <div className={cn("flex flex-col gap-1.5", className)}>
      {label && (
        <label id={labelId} htmlFor={id} className="text-xs font-medium text-text">
          {label}
          {required && <span className="ms-0.5 text-danger-text">*</span>}
        </label>
      )}
      <MenuSelect
        id={id}
        value={value}
        onChange={onChange}
        disabled={disabled}
        placeholder={placeholder}
        aria-labelledby={label ? labelId : undefined}
        aria-invalid={!!error || undefined}
        aria-required={required || undefined}
        className={selectClassName}
        {...props}
      >
        {options.map((option) => (
          <option key={option.value} value={option.value}>
            {option.label}
          </option>
        ))}
      </MenuSelect>
      {error ? (
        <p className="text-[11px] text-danger-text">{error}</p>
      ) : hint ? (
        <p className="text-[11px] text-text-muted">{hint}</p>
      ) : null}
    </div>
  );
}
