"use client";

import {
  type CSSProperties,
  type ReactNode,
  useEffect,
  useEffectEvent,
  useRef,
  useState,
} from "react";
import { useNotificationStore } from "@/store/notificationStore";
import { IconButton } from "../Button";
import { Icon } from "../Icon";
import { readMotionMs } from "../live/motion";
import { useClosingMotion } from "../useClosingMotion";
import { keepFocusInOverlay } from "../useOverlay";

const MOST_SHOWN = 3;
const STACK_STYLE: CSSProperties & Record<"--snackbars-most", number> = {
  "--snackbars-most": MOST_SHOWN,
};

const KINDS = {
  success: { icon: "check_circle", spoken: null, timeouts: 1 },
  info: { icon: "info", spoken: null, timeouts: 1 },
  warning: { icon: "warning", spoken: "Warning: ", timeouts: 1 },
  error: { icon: "error", spoken: "Error: ", timeouts: 2 },
} as const;

interface Notification {
  id: number;
  type: keyof typeof KINDS;
  title: string | null;
  message: string;
}

interface NotificationState {
  notifications: Notification[];
  removeNotification: (id: number) => void;
}

export function Toasts() {
  const notifications = useNotificationStore((s: NotificationState) => s.notifications);
  return (
    <div
      aria-live="polite"
      data-snackbars
      style={STACK_STYLE}
      className="snackbars pointer-events-none fixed inset-x-0 top-[calc(var(--snackbars-margin)+env(safe-area-inset-top))] z-[110] mx-auto flex w-[calc(var(--space-32)*12)] max-w-[calc(100vw-2*var(--snackbars-margin))] flex-col-reverse md:inset-x-auto md:end-(--snackbars-margin) md:top-auto md:bottom-(--snackbars-margin) md:flex-col"
    >
      {notifications.slice(0, MOST_SHOWN).map((notification) => (
        <Snackbar key={notification.id} {...notification} />
      ))}
    </div>
  );
}

function Snackbar({ id, type, title, message }: Notification) {
  const remove = useNotificationStore((s: NotificationState) => s.removeNotification);
  const { icon, spoken, timeouts } = KINDS[type];
  const rootRef = useRef<HTMLDivElement>(null);
  const returnTo = useRef<Element | null>(null);
  const [hovered, setHovered] = useState(false);
  const [focused, setFocused] = useState(false);
  const held = hovered || focused;
  useClosingMotion(rootRef, `snackbar-${id}`);

  const leave = useEffectEvent(() => remove(id));
  useEffect(() => {
    if (held) return;
    const timer = setTimeout(leave, timeouts * readMotionMs("--motion-snackbar-timeout"));
    return () => clearTimeout(timer);
  }, [held, timeouts]);

  const dismiss = () => {
    if (focused && returnTo.current instanceof HTMLElement) returnTo.current.focus();
    remove(id);
  };

  return (
    <div ref={rootRef} className="snackbar-room grid grid-rows-[minmax(0,1fr)]">
      <div
        data-overlay-part
        className="snackbar ui-on-inverse pointer-events-auto mb-(--snackbar-gap) flex min-w-0 items-center self-end md:mt-(--snackbar-gap) md:mb-0 md:self-start gap-(--space-4) rounded-brand bg-inverse py-(--snackbar-padding) ps-(--space-16) pe-(--space-4) text-body-medium text-inverse-fg shadow-elev"
        onPointerEnter={() => setHovered(true)}
        onPointerLeave={() => setHovered(false)}
        onMouseDown={keepFocusInOverlay}
        data-owns-escape
        onFocus={(e) => {
          if (!e.currentTarget.contains(e.relatedTarget))
            returnTo.current = e.relatedTarget ?? returnTo.current;
          setFocused(true);
        }}
        onBlur={(e) => setFocused(e.currentTarget.contains(document.activeElement))}
        onKeyDown={(e) => {
          if (e.key !== "Escape") return;
          e.stopPropagation();
          dismiss();
        }}
      >
        <Icon name={icon} size={20} filled className="me-(--space-4)" />
        <Words>
          {spoken && <span className="sr-only">{spoken}</span>}
          {title && <p className="text-label-large">{title}</p>}
          <p className="whitespace-pre-wrap">{message}</p>
        </Words>
        <IconButton icon="close" label="Dismiss" className="text-inverse-fg" onClick={dismiss} />
      </div>
    </div>
  );
}

function Words({ children }: { children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  const [overflows, setOverflows] = useState(false);
  useEffect(() => {
    const words = ref.current;
    if (!words) return;
    const observer = new ResizeObserver(() =>
      setOverflows(words.scrollHeight > words.clientHeight),
    );
    observer.observe(words);
    return () => observer.disconnect();
  }, []);
  return (
    <div
      ref={ref}
      tabIndex={overflows ? 0 : undefined}
      className="snackbar-words min-w-0 flex-1 wrap-anywhere"
    >
      {children}
    </div>
  );
}
