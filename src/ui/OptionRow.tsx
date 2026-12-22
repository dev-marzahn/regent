import type { ReactNode } from "react";
import { cn } from "./cn";
import { Icon } from "./Icon";

export const optionRowClass = ({ checked, danger }: { checked?: boolean; danger?: boolean }) =>
  cn(
    "ui-control flex min-h-(--ui-target) w-full items-center gap-(--space-12) rounded-medium px-(--space-12) py-(--space-4) text-start text-label-large focus-visible:z-1",
    danger && "text-danger-text",
    checked && "bg-accent-soft text-accent-text",
  );

export function OptionRowContent({
  icon,
  children,
  detail,
  trailing,
  checked,
}: {
  icon?: string;
  children: ReactNode;
  detail?: ReactNode;
  trailing?: ReactNode;
  checked?: boolean;
}) {
  return (
    <>
      {icon && <Icon name={icon} size={24} />}
      <span className="min-w-0 flex-1">
        <span className="block truncate">{children}</span>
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
