"use client";

import { useEffect, useId, useRef, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { Button, IconButton } from "./Button";
import { cn } from "./cn";
import { useClosingMotion } from "./useClosingMotion";
import { FOCUSABLE, useOverlay } from "./useOverlay";

const SHEET_WIDTH = "w-full max-w-[calc(var(--space-32)*20)]";
const SIZES = {
  sm: "md:max-w-[calc(var(--space-32)*12)]",
  md: "md:max-w-[calc(var(--space-32)*14)]",
  lg: "md:max-w-[calc(var(--space-32)*16)]",
  xl: "md:max-w-[calc(var(--space-32)*18)]",
};
const GREATEST_HEIGHT =
  "max-h-[calc(100dvh-var(--space-32)-env(safe-area-inset-top))] md:max-h-[calc(100dvh-var(--space-32))]";

/** Controls that open the on-screen keyboard when focused. */
const TEXT_ENTRY =
  "input:not([type=hidden],[type=checkbox],[type=radio],[type=button],[type=submit],[type=reset],[type=range],[type=color],[type=file],[disabled],[readonly]),textarea:not([disabled],[readonly]),[contenteditable]:not([contenteditable=false])";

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

type DialogProps = {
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

type ModalProps = DialogProps & { role: "dialog" | "alertdialog"; headerAction?: ReactNode };

export function Dialog(props: DialogProps) {
  const { onClose, dismissible = true } = props;
  return (
    <Modal
      {...props}
      role="dialog"
      headerAction={
        <IconButton
          icon="close"
          label="Close"
          onClick={onClose}
          disabled={!dismissible}
          className="-my-2 -me-2"
        />
      }
    />
  );
}

function Modal({ open, identity, ...surface }: ModalProps) {
  const mountedId = useId();
  if (!open || typeof document === "undefined") return null;
  return createPortal(
    <ModalSurface {...surface} identity={identity ?? mountedId} />,
    document.body,
  );
}

function ModalSurface({
  identity,
  role,
  onClose,
  title,
  headerAction,
  description,
  footer,
  size = "md",
  dismissible = true,
  className,
  children,
}: Omit<ModalProps, "open" | "identity"> & { identity: string }) {
  const rootRef = useRef<HTMLDivElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const titleId = useId();
  const descId = useId();
  const dismiss = () => {
    if (dismissible) onClose();
  };
  useClosingMotion(rootRef, identity);
  useOverlay(panelRef, dismiss);
  useEffect(() => {
    if (panelRef.current) initialFocus(panelRef.current, fieldAutofocus()).focus();
  }, []);

  return (
    <div
      ref={rootRef}
      className="fixed inset-0 z-[100] flex items-end justify-center md:items-center md:p-4"
    >
      <div
        aria-hidden="true"
        data-overlay-part
        className="dialog-scrim absolute inset-0 bg-scrim"
        onClick={dismiss}
      />
      <div
        ref={panelRef}
        data-overlay-part
        role={role}
        aria-modal="true"
        aria-labelledby={titleId}
        aria-describedby={description ? descId : undefined}
        tabIndex={-1}
        className={cn(
          "dialog-surface text-body-large relative flex flex-col overflow-hidden bg-surface text-text outline-none",
          "rounded-t-brand-lg pb-[env(safe-area-inset-bottom)] md:rounded-brand-lg md:pb-0",
          GREATEST_HEIGHT,
          SHEET_WIDTH,
          SIZES[size],
          className,
        )}
      >
        <span
          aria-hidden="true"
          className="mt-4 h-1 w-8 shrink-0 self-center rounded-pill bg-text-subtle md:hidden"
        />
        <div className="flex shrink-0 items-center gap-2 px-6 pt-5 md:pt-6">
          <h2 id={titleId} className="text-headline-small min-w-0 flex-1 wrap-anywhere">
            {title}
          </h2>
          {headerAction}
        </div>
        <div
          data-dialog-body
          className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-6 py-3 last:pb-6"
        >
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
        {footer && (
          <div className="flex shrink-0 flex-wrap items-center justify-end gap-2 px-6 pb-6 pt-2">
            {footer}
          </div>
        )}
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
