"use client";

import {
  useEffect,
  useId,
  useRef,
  type ComponentProps,
  type ReactNode,
  type RefObject,
} from "react";
import { createPortal } from "react-dom";
import { Button, IconButton } from "./Button";
import { cn } from "./cn";
import { useClosingMotion } from "./useClosingMotion";
import { FOCUSABLE, TEXT_ENTRY, useOverlay } from "./useOverlay";
import { useSheetHeightMotion } from "./useSheetHeightMotion";

const SHEET_WIDTH = "w-full max-w-[calc(var(--space-32)*20)]";
const SIZES = {
  sm: "md:max-w-[calc(var(--space-32)*12)]",
  md: "md:max-w-[calc(var(--space-32)*14)]",
  lg: "md:max-w-[calc(var(--space-32)*16)]",
  xl: "md:max-w-[calc(var(--space-32)*18)]",
};
const GREATEST_HEIGHT =
  "max-h-[calc(100dvh-var(--space-32)-env(safe-area-inset-top))] md:max-h-[calc(100dvh-var(--space-32))]";
const SHAPES = {
  centred: { root: "md:items-center md:p-4", scrim: "", surface: "" },
  standing: {
    root: "md:pointer-events-none md:z-40 md:items-stretch md:justify-end md:p-2 md:pt-[calc(var(--top-bar-height)+var(--space-8))]",
    scrim: "md:invisible",
    surface: "max-md:h-dvh md:pointer-events-auto ltr:md:origin-right rtl:md:origin-left",
  },
};

/**
 * Whether opening a dialog may focus its first field: only with a mouse/trackpad
 * (hover + fine pointer). On touch the dialog is a bottom sheet, and a focused
 * field would pop the keyboard over it.
 */
export function fieldAutofocus(): boolean {
  try {
    return window.matchMedia("(hover: hover) and (pointer: fine)").matches;
  } catch {
    return false;
  }
}

/**
 * The one initial-focus rule for every dialog. With a fine pointer: a
 * `[data-autofocus]` element, else the first text field in the body, else the
 * first focusable body control, else the panel. On touch: `[data-autofocus]`
 * unless it is a text field, else the panel itself (Esc and screen readers still
 * land in the dialog, no keyboard pops). Use `data-autofocus`, never `autoFocus`.
 */
export function initialFocus(panel: HTMLElement, fields: boolean): HTMLElement {
  const marked = panel.querySelector<HTMLElement>("[data-autofocus]");
  const isText = (el: Element) => el.matches(TEXT_ENTRY) || !!el.querySelector(TEXT_ENTRY);
  if (!fields) return marked && !isText(marked) ? marked : panel;
  return (
    marked ??
    panel.querySelector<HTMLElement>(`[data-dialog-body] :is(${TEXT_ENTRY})`) ??
    panel.querySelector<HTMLElement>(`[data-dialog-body] :is(${FOCUSABLE})`) ??
    panel
  );
}

type SurfaceProps = {
  open: boolean;
  identity?: string;
  onClose: () => void;
  title: ReactNode;
  description?: ReactNode;
  footer?: ReactNode;
  size?: keyof typeof SIZES;
  /** false while a request is in flight: Esc, scrim and × stay inert. */
  dismissible?: boolean;
  className?: string;
  children?: ReactNode;
};

type DialogProps = SurfaceProps & { headerControls?: ReactNode; showClose?: boolean };
type ModalProps = SurfaceProps & { role: "dialog" | "alertdialog"; headerControls?: ReactNode };

export function Dialog({ headerControls, showClose = true, ...props }: DialogProps) {
  const { onClose, dismissible = true } = props;
  return (
    <Modal
      {...props}
      role="dialog"
      headerControls={
        <>
          {headerControls}
          {showClose && (
            <IconButton icon="close" label="Close" onClick={onClose} disabled={!dismissible} />
          )}
        </>
      }
    />
  );
}

type OverlaySurfaceProps = Omit<ModalProps, "open" | "identity" | "onClose" | "dismissible"> & {
  identity: string;
  shape: keyof typeof SHAPES;
  modal: boolean;
  surfaceRef: RefObject<HTMLDivElement | null>;
  onDismiss: () => void;
  toolbar?: ReactNode;
  bodyProps?: Pick<ComponentProps<"div">, "ref" | "role" | "aria-label" | "tabIndex">;
};

function Modal({ open, identity, ...surface }: ModalProps) {
  const mountedId = useId();
  if (!open || typeof document === "undefined") return null;
  return createPortal(
    <ModalSurface {...surface} identity={identity ?? mountedId} />,
    document.body,
  );
}

function ModalSurface({
  onClose,
  dismissible = true,
  ...surface
}: Omit<ModalProps, "open" | "identity"> & { identity: string }) {
  const panelRef = useRef<HTMLDivElement>(null);
  const dismiss = () => {
    if (dismissible) onClose();
  };
  useOverlay(panelRef, dismiss);
  useEffect(() => {
    if (panelRef.current) initialFocus(panelRef.current, fieldAutofocus()).focus();
  }, []);
  return (
    <OverlaySurface {...surface} shape="centred" modal surfaceRef={panelRef} onDismiss={dismiss} />
  );
}

export function OverlaySurface({
  identity,
  shape,
  role,
  modal,
  surfaceRef,
  onDismiss,
  title,
  headerControls,
  toolbar,
  description,
  footer,
  size = "md",
  bodyProps,
  className,
  children,
}: OverlaySurfaceProps) {
  const rootRef = useRef<HTMLDivElement>(null);
  const titleId = useId();
  const descId = useId();
  const look = SHAPES[shape];
  useClosingMotion(rootRef, identity);
  useSheetHeightMotion(surfaceRef);

  return (
    <div
      ref={rootRef}
      className={cn("fixed inset-0 z-[100] flex items-end justify-center", look.root)}
    >
      <div
        aria-hidden="true"
        data-overlay-part
        className={cn("dialog-scrim absolute inset-0 bg-scrim", look.scrim)}
        onClick={onDismiss}
      />
      <div
        ref={surfaceRef}
        data-overlay-part
        role={role}
        aria-modal={modal || undefined}
        aria-labelledby={titleId}
        aria-describedby={description ? descId : undefined}
        tabIndex={-1}
        className={cn(
          "dialog-surface text-body-large relative flex flex-col overflow-hidden bg-surface text-text outline-none",
          "rounded-t-brand-lg pb-[env(safe-area-inset-bottom)] md:rounded-brand-lg md:pb-0",
          GREATEST_HEIGHT,
          SHEET_WIDTH,
          SIZES[size],
          look.surface,
          className,
        )}
      >
        <span
          aria-hidden="true"
          className="mt-4 h-1 w-8 shrink-0 self-center rounded-pill bg-text-subtle md:hidden"
        />
        <div data-sheet-part className="flex shrink-0 items-center gap-2 px-6 pt-5 md:pt-6">
          <h2 id={titleId} className="text-headline-small min-w-0 flex-1 wrap-anywhere">
            {title}
          </h2>
          <div className="-my-2 -me-2 flex shrink-0 items-center empty:hidden">
            {headerControls}
          </div>
        </div>
        {toolbar && (
          <div data-sheet-part className="shrink-0 border-b border-border px-6 py-3 max-lg:pt-4">
            {toolbar}
          </div>
        )}
        <div
          data-dialog-body
          {...bodyProps}
          className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-6 pt-3"
        >
          <div data-sheet-part className={footer ? "pb-3" : "pb-6"}>
            {description && (
              <p
                id={descId}
                className="text-body-medium mb-3 wrap-anywhere text-text-muted last:mb-0"
              >
                {description}
              </p>
            )}
            {children}
          </div>
        </div>
        <div
          data-sheet-part
          className={cn(
            "flex shrink-0 flex-wrap items-center justify-end gap-2 px-6 pb-6 pt-2",
            !footer && "hidden",
          )}
        >
          {footer}
        </div>
      </div>
    </div>
  );
}

/**
 * Yes/no confirmation. Confirm is never the initially focused control, so a stray
 * Enter can't trigger the action; while `loading` it can't be dismissed.
 */
export function ConfirmDialog({
  open,
  onClose,
  onConfirm,
  title,
  message,
  confirmText = "Confirm",
  cancelText = "Cancel",
  variant = "danger",
  confirmIcon,
  loading = false,
}: {
  open: boolean;
  onClose: () => void;
  onConfirm: () => void;
  title: ReactNode;
  message: ReactNode;
  confirmText?: string;
  cancelText?: string;
  variant?: "danger" | "primary";
  confirmIcon?: string;
  loading?: boolean;
}) {
  return (
    <Modal
      role="alertdialog"
      open={open}
      onClose={onClose}
      title={title}
      description={message}
      size="sm"
      dismissible={!loading}
      footer={
        <>
          <Button variant="ghost" onClick={onClose} disabled={loading} data-autofocus>
            {cancelText}
          </Button>
          <Button variant={variant} onClick={onConfirm} loading={loading} icon={confirmIcon}>
            {confirmText}
          </Button>
        </>
      }
    />
  );
}
