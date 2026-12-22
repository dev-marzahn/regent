"use client";

import { Fragment, useMemo, useRef, type RefObject } from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { useHeaderSearchStore } from "@/store/headerSearchStore";
import { translate } from "@/i18n/runtime";
import { IconButton } from "../Button";
import { cn } from "../cn";
import { BeforeChange, captureLeaving, fadeInAfterLeaving } from "../contentMotion";
import { Icon } from "../Icon";
import { SearchInput } from "../Field";
import { ProviderLogo } from "../ProviderLogo";
import { getPageMeta } from "./pageMeta";
import { useFrameSlots } from "./slots";

const TITLE_LINK =
  "ui-control flex min-h-(--ui-target) min-w-(--ui-target) items-center rounded-tag px-1 [--ui-layer-inset:calc((var(--ui-target)-var(--target-dense))/2)_0px]";

function captureTitleChange(title: HTMLElement | null) {
  if (!title) return null;
  const leave = captureLeaving(title);
  return () => {
    leave();
    fadeInAfterLeaving(title);
  };
}

export function TopBar({
  onMenu,
  menuRef,
}: {
  onMenu: () => void;
  menuRef: RefObject<HTMLButtonElement | null>;
}) {
  const pathname = usePathname() ?? "";
  const titleRef = useRef<HTMLDivElement>(null);
  const meta = useMemo(() => getPageMeta(pathname), [pathname]);
  const { setCenter, setActions } = useFrameSlots();

  return (
    <header className="relative z-1 box-content flex h-12 shrink-0 items-center gap-2 border-b border-border bg-surface px-3 pt-[env(safe-area-inset-top)] sm:gap-4 md:px-4">
      <IconButton
        ref={menuRef}
        icon="menu"
        label="Open menu"
        size="md"
        onClick={onMenu}
        className="-ms-1 md:hidden"
      />

      <BeforeChange
        of={{ title: [...meta.crumbs.map((c) => c.label), meta.title].join("/") }}
        capture={() => captureTitleChange(titleRef.current)}
      />
      <div ref={titleRef} className="min-w-0">
        {meta.crumbs.length ? (
          <nav aria-label="Breadcrumb" className="flex min-w-0 items-center gap-1.5">
            {meta.crumbs.map((c, i) => (
              <Fragment key={`${c.label}-${i}`}>
                {i > 0 && <Icon name="chevron_right" size={16} className="text-text-subtle" />}
                {c.href ? (
                  <Link
                    href={c.href}
                    className={cn(
                      TITLE_LINK,
                      "text-title-medium hidden shrink-0 text-text-muted sm:flex",
                    )}
                  >
                    {translate(c.label)}
                  </Link>
                ) : (
                  <span aria-current="page" className="flex min-w-0 items-center gap-2">
                    {c.image && <ProviderLogo src={c.image} name={c.label} size={20} />}
                    <h1 className="text-title-large truncate">{translate(c.label)}</h1>
                  </span>
                )}
              </Fragment>
            ))}
          </nav>
        ) : (
          <h1 className="text-title-large flex">
            <Link href={pathname} className={cn(TITLE_LINK, "-ms-1")}>
              <span className="truncate">{translate(meta.title)}</span>
            </Link>
          </h1>
        )}
      </div>

      <div
        ref={setCenter}
        className="hidden min-w-0 flex-1 items-center gap-4 overflow-hidden md:flex"
      />
      <div className="flex-1 md:hidden" />

      <div className="flex shrink-0 items-center gap-2">
        <HeaderSearch />
        <div ref={setActions} className="flex items-center gap-2" />
      </div>
    </header>
  );
}

function HeaderSearch() {
  const visible = useHeaderSearchStore((s) => s.visible);
  const query = useHeaderSearchStore((s) => s.query);
  const placeholder = useHeaderSearchStore((s) => s.placeholder);
  const setQuery = useHeaderSearchStore((s) => s.setQuery);
  if (!visible) return null;
  return (
    <SearchInput
      value={query}
      onChange={(e) => setQuery(e.target.value)}
      placeholder={placeholder}
      className="w-40 sm:w-56"
    />
  );
}
