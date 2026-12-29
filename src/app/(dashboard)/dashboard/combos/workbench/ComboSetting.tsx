import type { ReactNode } from "react";

export function ComboSetting({
  title,
  hint,
  note,
  children,
}: {
  title: string;
  hint: ReactNode;
  note?: ReactNode;
  children: ReactNode;
}) {
  return (
    <div className="flex flex-col gap-3 py-4">
      <div className="flex flex-col gap-3 wide-pane:flex-row wide-pane:items-start wide-pane:justify-between">
        <div className="min-w-0 wide-pane:max-w-sm">
          <div className="text-title-medium">{title}</div>
          <div className="mt-0.5 text-body-medium text-text-muted">{hint}</div>
        </div>
        {children}
      </div>
      {note}
    </div>
  );
}
