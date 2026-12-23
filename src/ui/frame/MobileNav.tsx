"use client";

import { useEffect, useEffectEvent, useId, useRef, type RefObject } from "react";
import { createPortal } from "react-dom";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { useTheme } from "@/shared/hooks/useTheme";
import { FROM_MD } from "../breakpoints";
import { IconButton } from "../Button";
import { cn } from "../cn";
import { Icon } from "../Icon";
import { Logo } from "../Logo";
import { useClosingMotion } from "../useClosingMotion";
import { useOverlay } from "../useOverlay";
import { NAV, SETTINGS_HREF, isActive } from "./nav";
import { logout } from "./useFrameData";

const ITEM =
  "ui-control text-label-large flex min-h-(--target-touch) w-full items-center gap-3 rounded-brand px-3 text-text-muted aria-[current=page]:bg-accent-soft aria-[current=page]:text-accent-text";

type DrawerProps = {
  onClose: () => void;
  menuRef: RefObject<HTMLButtonElement | null>;
  flags: { enableTranslator?: boolean };
};

export function MobileNav({ open, ...drawer }: DrawerProps & { open: boolean }) {
  if (!open || typeof document === "undefined") return null;
  return createPortal(<Drawer {...drawer} />, document.body);
}

function useCloseOnceRailShows(onClose: () => void) {
  const close = useEffectEvent(onClose);
  useEffect(() => {
    const railShows = window.matchMedia(FROM_MD);
    const onChange = () => close();
    railShows.addEventListener("change", onChange);
    return () => railShows.removeEventListener("change", onChange);
  }, []);
}

function Drawer({ onClose, menuRef, flags }: DrawerProps) {
  const pathname = usePathname() ?? "";
  const { isDark, toggleTheme } = useTheme() as { isDark: boolean; toggleTheme: () => void };
  const titleId = useId();
  const rootRef = useRef<HTMLDivElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  useClosingMotion(rootRef, "navigation");
  useOverlay(panelRef, onClose, menuRef);
  useEffect(() => panelRef.current?.focus(), []);
  useCloseOnceRailShows(onClose);

  const link = (href: string, label: string, icon: string, active: boolean) => (
    <Link
      key={href}
      href={href}
      onClick={onClose}
      aria-current={active ? "page" : undefined}
      className={ITEM}
    >
      <Icon name={icon} size={20} filled={active} />
      <span className="truncate">{label}</span>
    </Link>
  );

  return (
    <div ref={rootRef} className="fixed inset-0 z-[100] md:hidden">
      <div
        aria-hidden="true"
        data-overlay-part
        className="dialog-scrim absolute inset-0 bg-scrim"
        onClick={onClose}
      />
      <div
        ref={panelRef}
        data-overlay-part
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        tabIndex={-1}
        className="ui-drawer absolute inset-y-0 start-0 flex w-[min(calc(var(--space-32)*10),100vw)] flex-col rounded-e-brand-lg border-e border-border bg-bg-alt shadow-elev overflow-y-auto overscroll-contain p-3 pt-[max(0.75rem,env(safe-area-inset-top))] pb-[max(0.75rem,env(safe-area-inset-bottom))] ltr:ps-[max(0.75rem,env(safe-area-inset-left))] rtl:ps-[max(0.75rem,env(safe-area-inset-right))] text-text outline-none"
      >
        <div className="mb-3 flex items-center gap-2 ps-3">
          <Logo size={32} />
          <h2 id={titleId} className="text-title-large min-w-0 flex-1 truncate">
            Elizabeth&rsquo;s Proxy
          </h2>
          <IconButton icon="close" label="Close" size="md" onClick={onClose} />
        </div>
        <nav aria-label="Main" className="flex-1">
          {NAV.map((g) => (
            <div key={g.id} className="mb-3 space-y-0.5">
              <div className="text-label-medium px-3 pb-1 text-text-muted">{g.label}</div>
              {g.items
                .filter((i) => !i.flag || flags[i.flag])
                .map((i) => link(i.href, i.label, i.icon, isActive(pathname, i.href)))}
            </div>
          ))}
        </nav>
        <div className="mt-auto space-y-0.5 border-t border-border pt-3">
          {link(SETTINGS_HREF, "Settings", "tune", pathname.startsWith(SETTINGS_HREF))}
          <button type="button" onClick={toggleTheme} className={ITEM}>
            <Icon name={isDark ? "light_mode" : "dark_mode"} size={20} />
            {isDark ? "Light mode" : "Dark mode"}
          </button>
          <button type="button" onClick={logout} className={cn(ITEM, "text-danger-text")}>
            <Icon name="logout" size={20} />
            Log out
          </button>
        </div>
      </div>
    </div>
  );
}
