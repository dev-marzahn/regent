"use client";

import { useEffect, type ReactNode, type RefObject } from "react";
import { createPortal } from "react-dom";
import { useFromMd } from "./breakpoints";
import { IconButton } from "./Button";
import { OverlaySurface } from "./Dialog";
import { isTopOverlay, useOverlay } from "./useOverlay";

export function StandingPanel({
  identity,
  title,
  toolbar,
  footer,
  surfaceRef,
  bodyRef,
  findReturnTarget,
  onClose,
  children,
}: {
  identity: string;
  title: string;
  toolbar?: ReactNode;
  footer?: ReactNode;
  surfaceRef: RefObject<HTMLDivElement | null>;
  bodyRef: RefObject<HTMLDivElement | null>;
  findReturnTarget: () => HTMLElement | null;
  onClose: () => void;
  children: ReactNode;
}) {
  const standing = useFromMd();
  useOverlay(
    surfaceRef,
    onClose,
    undefined,
    standing ? "leaves it open" : "stays inside",
    findReturnTarget,
  );
  useEffect(() => surfaceRef.current?.focus(), [surfaceRef]);
  useEffect(() => {
    const surface = surfaceRef.current;
    if (standing || !surface || !isTopOverlay(surface)) return;
    if (!surface.contains(document.activeElement)) surface.focus();
  }, [surfaceRef, standing]);

  return createPortal(
    <OverlaySurface
      identity={identity}
      shape="standing"
      role="dialog"
      modal={!standing}
      surfaceRef={surfaceRef}
      onDismiss={onClose}
      title={title}
      headerControls={<IconButton icon="close" label="Close" onClick={onClose} />}
      toolbar={
        toolbar && <div className="border-b border-border px-6 py-3 max-lg:pt-4">{toolbar}</div>
      }
      footer={standing && footer}
      size="xl"
      bodyProps={{ ref: bodyRef, tabIndex: 0, role: "group", "aria-label": title }}
    >
      {children}
    </OverlaySurface>,
    document.body,
  );
}
