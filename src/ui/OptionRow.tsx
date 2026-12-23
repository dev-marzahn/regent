import type { ComponentProps, ReactNode } from "react";
import { cn } from "./cn";
import { Icon } from "./Icon";

export const optionRowClass = ({ checked, danger }: { checked?: boolean; danger?: boolean }) =>
  cn(
    "ui-control flex min-h-(--ui-target) w-full items-center gap-(--space-12) rounded-medium px-(--space-12) py-(--space-4) text-start text-label-large focus-visible:z-1 data-focus:z-1",
    danger && "text-danger-text",
    checked && "bg-accent-soft text-accent-text",
  );

export function ListboxOption({
  checked,
  highlight,
  detail,
  children,
  ...row
}: Omit<ComponentProps<"div">, "role" | "className"> & {
  checked: boolean;
  highlight?: "focus" | "hover";
  detail?: ReactNode;
}) {
  return (
    <div
      {...row}
      role="option"
      tabIndex={-1}
      aria-selected={checked}
      data-focus={highlight === "focus" || undefined}
      data-hover={highlight === "hover" || undefined}
      className={cn(optionRowClass({ checked }), "ui-listbox-option")}
    >
      <OptionRowContent checked={checked} detail={detail} wrap>
        {children}
      </OptionRowContent>
    </div>
  );
}

export function OptionRowContent({
  icon,
  children,
  detail,
  trailing,
  checked,
  wrap,
}: {
  icon?: string;
  children: ReactNode;
  detail?: ReactNode;
  trailing?: ReactNode;
  checked?: boolean;
  wrap?: boolean;
}) {
  return (
    <>
      {icon && <Icon name={icon} size={24} />}
      <span className={cn("min-w-0 flex-1", wrap && "wrap-anywhere")}>
        <span className={cn("block", !wrap && "ui-cut-line truncate")}>{children}</span>
        {detail && <span className="block text-body-small text-text-muted">{detail}</span>}
      </span>
      {trailing}
      {checked !== undefined && (
        <Icon
          name="check"
          size={20}
          className={cn(
            "transition-opacity duration-(--motion-effects-fast-duration) ease-effects-fast motion-reduce:transition-none",
            !checked && "opacity-0",
          )}
        />
      )}
    </>
  );
}
