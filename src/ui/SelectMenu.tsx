"use client";

import {
  useEffect,
  useId,
  useRef,
  type AriaAttributes,
  type PointerEvent,
  type ReactNode,
  type RefObject,
} from "react";
import { cn } from "./cn";
import { ListboxOption } from "./OptionRow";
import { MenuLabel, menuSurfaceClass } from "./Popover";
import { inGroups, type SelectOption } from "./selectOptions";
import { useAnchoredPlacement } from "./useAnchoredPlacement";
import { useClosingMotion } from "./useClosingMotion";
import { useOverlay, usePressOutside } from "./useOverlay";

export type Highlight = { value?: string; by: "key" | "press" | "pointer" };

export const optionId = (menuId: string, options: SelectOption[], value?: string) => {
  const index = options.findIndex((option) => option.value === value);
  return index < 0 ? undefined : `${menuId}-${index}`;
};

function usePointerMoved() {
  const last = useRef<string>(null);
  return ({ clientX, clientY }: PointerEvent) => {
    const before = last.current;
    last.current = `${clientX},${clientY}`;
    return before !== null && before !== last.current;
  };
}

export function SelectMenu({
  id,
  options,
  chosen,
  highlight,
  onHighlight,
  onPick,
  onClose,
  anchorRef,
  triggerRef,
  ...name
}: {
  id: string;
  options: SelectOption[];
  chosen?: string;
  highlight: Highlight;
  onHighlight: (highlight: Highlight) => void;
  onPick: (value: string) => void;
  onClose: () => void;
  anchorRef: RefObject<HTMLElement | null>;
  triggerRef: RefObject<HTMLElement | null>;
} & Pick<AriaAttributes, "aria-label" | "aria-labelledby">) {
  const menuRef = useRef<HTMLDivElement>(null);
  const pointerMoved = usePointerMoved();
  useAnchoredPlacement(menuRef, anchorRef, "bottom-start");
  useClosingMotion(menuRef, anchorRef);
  useOverlay(menuRef, onClose, triggerRef, "closes and moves on");
  usePressOutside(menuRef, onClose, triggerRef);
  useEffect(() => triggerRef.current?.focus({ preventScroll: true }), [triggerRef]);
  useEffect(() => {
    if (highlight.by === "pointer") return;
    menuRef.current
      ?.querySelector(":is([data-focus], [data-hover])")
      ?.scrollIntoView({ block: "nearest" });
  }, [highlight]);

  return (
    <div
      {...name}
      ref={menuRef}
      id={id}
      role="listbox"
      tabIndex={-1}
      data-overlay-part
      onMouseDown={(event) => event.preventDefault()}
      className={cn(
        menuSurfaceClass,
        "scroll-py-(--space-4) max-h-[min(var(--space-32)*12,var(--anchor-room))] min-w-[max(var(--space-32)*6,var(--anchor-width))] max-w-[min(max(var(--space-32)*10,var(--anchor-width)),100vw-var(--space-16))]",
      )}
    >
      {inGroups(options).map((group) => (
        <OptionGroup key={group.options[0].value} label={group.label}>
          {group.options.map(({ value, content, disabled }) => {
            const highlighted = value === highlight.value;
            const look = highlight.by === "key" ? "focus" : "hover";
            return (
              <ListboxOption
                key={value}
                id={optionId(id, options, value)}
                checked={value === chosen}
                highlight={highlighted ? look : undefined}
                aria-disabled={disabled || undefined}
                data-value={value}
                onPointerMove={(event) => {
                  if (!pointerMoved(event) || (highlighted && highlight.by === "pointer")) return;
                  onHighlight({ value, by: "pointer" });
                }}
                onClick={disabled ? undefined : () => onPick(value)}
              >
                {content}
              </ListboxOption>
            );
          })}
        </OptionGroup>
      ))}
    </div>
  );
}

function OptionGroup({ label, children }: { label?: string; children: ReactNode }) {
  const labelId = useId();
  if (!label) return children;
  return (
    <div role="group" aria-labelledby={labelId}>
      <div id={labelId}>
        <MenuLabel>{label}</MenuLabel>
      </div>
      {children}
    </div>
  );
}
