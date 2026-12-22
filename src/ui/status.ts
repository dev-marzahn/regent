/**
 * The one status vocabulary for the whole UI. Every health indicator
 * (provider, connection, combo, pipeline, tunnel…) maps onto these.
 * See docs/DESIGN.md "Status".
 */
export type Status = "ok" | "degraded" | "error" | "paused" | "ready" | "none" | "pending";

export const STATUS: Record<Status, { label: string; dot: string; text: string; halo: string }> = {
  ok: {
    label: "Healthy",
    dot: "bg-success-text",
    text: "text-success-text",
    halo: "bg-success-soft",
  },
  degraded: {
    label: "Degraded",
    dot: "bg-warning-text",
    text: "text-warning-text",
    halo: "bg-warning-soft",
  },
  error: {
    label: "Failing",
    dot: "bg-danger-text",
    text: "text-danger-text",
    halo: "bg-danger-soft",
  },
  paused: {
    label: "Paused",
    dot: "bg-paused-text",
    text: "text-paused-text",
    halo: "bg-paused-soft",
  },
  ready: { label: "Ready", dot: "bg-info-text", text: "text-info-text", halo: "bg-info-soft" },
  none: {
    label: "Not connected",
    dot: "bg-transparent ring-(length:--space-2) ring-inset ring-text-subtle",
    text: "text-text-muted",
    halo: "bg-transparent",
  },
  pending: {
    label: "Checking",
    dot: "bg-accent-text",
    text: "text-accent-text",
    halo: "bg-accent-soft",
  },
};

/** Sort order for lists: problems first, unconfigured last. */
export const STATUS_ORDER: Record<Status, number> = {
  error: 0,
  degraded: 1,
  pending: 2,
  ok: 3,
  ready: 4,
  paused: 5,
  none: 6,
};

export const needsAttention = (s: Status) => s === "error" || s === "degraded";
