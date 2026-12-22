"use client";

import { Fragment, useRef } from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { useTheme } from "@/shared/hooks/useTheme";
import { BeforeChange, captureLeaving, fadeIn, slide } from "../contentMotion";
import { Icon } from "../Icon";
import { Logo } from "../Logo";
import { RailTooltip } from "./Tooltip";
import { AccountMenu } from "./AccountMenu";
import { NAV, SETTINGS_HREF, isActive, type NavItem } from "./nav";
import type { AuthInfo } from "./useFrameData";

const pillIn = (items: HTMLElement | null) => items?.querySelector<HTMLElement>(".ui-rail-pill");

type Destination = { pathname: string; activeHref: string | null };

function capturePillMove(items: HTMLElement | null, previous: Destination, current: Destination) {
  const wentThere = previous.pathname !== current.pathname;
  if (!wentThere || previous.activeHref === current.activeHref) return null;
  const from = pillIn(items);
  const fromTop = from?.getBoundingClientRect().top;
  const leave = from && captureLeaving(from);
  return () => {
    const to = pillIn(items);
    if (!to) leave?.();
    else if (fromTop === undefined) fadeIn(to, "effects-fast");
    else slide(to, `0 ${fromTop - to.getBoundingClientRect().top}px`, "0 0", "spatial-fast");
  };
}

export function Rail({ flags, auth }: { flags: { enableTranslator?: boolean }; auth: AuthInfo }) {
  const pathname = usePathname() ?? "";
  const { isDark, toggleTheme } = useTheme() as { isDark: boolean; toggleTheme: () => void };
  const visible = (i: NavItem) => !i.flag || flags[i.flag];
  const itemsRef = useRef<HTMLDivElement>(null);
  const activeHref =
    NAV.flatMap((g) => g.items.filter(visible)).find((i) => isActive(pathname, i.href))?.href ??
    null;

  return (
    <nav
      aria-label="Main"
      className="hidden w-14 shrink-0 flex-col items-center border-e border-border bg-bg-alt py-1 md:flex lg:py-3"
    >
      <BeforeChange
        of={{ pathname, activeHref }}
        capture={(previous, current) => capturePillMove(itemsRef.current, previous, current)}
      />
      <Link
        href="/dashboard"
        aria-label="Elizabeth's Proxy home"
        className="ui-control grid min-h-(--ui-target) min-w-(--ui-target) shrink-0 place-items-center rounded-brand [--ui-layer-inset:calc((var(--ui-target)-var(--space-32))/2)] lg:mb-2"
      >
        <span className="rounded-brand shadow-warm">
          <Logo size={32} />
        </span>
      </Link>
      <div
        ref={itemsRef}
        className="flex min-h-0 w-full flex-1 flex-col items-center overflow-y-auto lg:gap-1 lg:py-1"
      >
        {NAV.map((g, gi) => (
          <Fragment key={g.id}>
            {gi > 0 && <div className="h-px lg:my-1 w-6 shrink-0 bg-border" />}
            {g.items.filter(visible).map((item) => {
              const active = item.href === activeHref;
              return (
                <RailTooltip key={item.href} label={item.label}>
                  <Link
                    href={item.href}
                    aria-label={item.label}
                    aria-current={active ? "page" : undefined}
                    className="ui-control ui-rail-item"
                  >
                    {active && <span aria-hidden className="ui-rail-pill" />}
                    <Icon name={item.icon} size={20} filled={active} />
                  </Link>
                </RailTooltip>
              );
            })}
          </Fragment>
        ))}
      </div>
      <div className="mt-2 flex shrink-0 flex-col items-center lg:gap-1">
        <RailTooltip label={isDark ? "Light mode" : "Dark mode"}>
          <button
            type="button"
            onClick={toggleTheme}
            aria-label={isDark ? "Switch to light mode" : "Switch to dark mode"}
            className="ui-control ui-rail-item"
          >
            <Icon name={isDark ? "light_mode" : "dark_mode"} size={20} />
          </button>
        </RailTooltip>
        <AccountMenu auth={auth} active={pathname.startsWith(SETTINGS_HREF)} />
      </div>
    </nav>
  );
}
