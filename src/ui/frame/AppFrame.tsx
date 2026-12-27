"use client";

import { useRef, useState, type ReactNode } from "react";
import { usePathname } from "next/navigation";
import { cn } from "../cn";
import { Rail } from "./Rail";
import { MobileNav } from "./MobileNav";
import { TopBar } from "./TopBar";
import { Toasts } from "./Toasts";
import { FrameSlotsProvider } from "./slots";
import { isFullBleed } from "./nav";
import { useFrameData } from "./useFrameData";
import { useHistoryTraversals } from "./historyTraversal";
import { usePageMotion } from "./usePageMotion";

/**
 * Dashboard shell: icon rail | (top bar / page). Pages render into the
 * scrolling content area; full-bleed routes (see isFullBleed) get the raw
 * area and manage their own panes.
 */
export function AppFrame({ children }: { children: ReactNode }) {
  const pathname = usePathname() ?? "";
  const [menuOpen, setMenuOpen] = useState(false);
  const menuRef = useRef<HTMLButtonElement>(null);
  const pageRef = useRef<HTMLDivElement>(null);
  const contentRef = useRef<HTMLDivElement>(null);
  usePageMotion(pageRef, contentRef, pathname);
  useHistoryTraversals();
  const { flags, auth } = useFrameData();
  const fullBleed = isFullBleed(pathname);

  return (
    <FrameSlotsProvider>
      <div className="text-body-large flex h-dvh w-full overflow-clip bg-bg pl-[env(safe-area-inset-left)] pr-[env(safe-area-inset-right)] text-text">
        <Rail flags={flags} auth={auth} />
        <MobileNav
          open={menuOpen}
          onClose={() => setMenuOpen(false)}
          menuRef={menuRef}
          flags={flags}
        />
        <div className="flex min-w-0 flex-1 flex-col">
          <TopBar menuRef={menuRef} onMenu={() => setMenuOpen(true)} />
          <div ref={pageRef} className="flex min-h-0 flex-1 flex-col">
            <main
              className={cn(
                "min-h-0 flex-1",
                fullBleed ? "flex flex-col overflow-hidden" : "overflow-y-auto",
              )}
            >
              <div
                ref={contentRef}
                className={
                  fullBleed
                    ? "contents"
                    : "ui-page mx-auto w-full max-w-7xl px-4 pb-[calc(1.5rem+env(safe-area-inset-bottom))] sm:px-6 lg:px-10 lg:pb-8"
                }
              >
                {children}
              </div>
            </main>
          </div>
        </div>
        <Toasts />
      </div>
    </FrameSlotsProvider>
  );
}
