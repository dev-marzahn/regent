"use client";

import {
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useRef,
  useState,
  type RefObject,
} from "react";
import {
  CodeBlock,
  Eyebrow,
  Icon,
  IconButton,
  Kbd,
  StandingPanel,
  StatGrid,
  StatusLabel,
  Tag,
} from "@/ui";
import { isTopOverlay } from "@/ui/useOverlay";
import { InlineGap } from "../../InlineGap";
import { RouteTrace } from "./RouteTrace";
import { fmtCompact, fmtCost, isFailed, type FeedItem } from "./useUsage";

type Raw = Record<string, any>;

const SECTIONS: { key: string; title: string; hint: string }[] = [
  { key: "request", title: "Client request", hint: "what your tool sent" },
  { key: "providerRequest", title: "Provider request", hint: "after translation" },
  { key: "providerResponse", title: "Provider response", hint: "raw, from upstream" },
  { key: "response", title: "Client response", hint: "what your tool received" },
];

export type Step = 1 | -1;

const STEP_KEYS = new Map<string, Step>([
  ["j", 1],
  ["ArrowDown", 1],
  ["k", -1],
  ["ArrowUp", -1],
]);
const OWNS_STEP_KEYS =
  "input,textarea,select,[contenteditable],[role=radiogroup],[role=combobox],[role=listbox],[role=menu]";

function useStepKeys(surfaceRef: RefObject<HTMLElement | null>, onStep: (dir: Step) => void) {
  const step = useEffectEvent(onStep);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const dir = STEP_KEYS.get(e.key);
      if (!dir || e.metaKey || e.ctrlKey || e.altKey || !isTopOverlay(surfaceRef.current)) return;
      if (e.target instanceof Element && e.target.closest(OWNS_STEP_KEYS)) return;
      e.preventDefault();
      step(dir);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [surfaceRef]);
}

export function RequestDrawer({
  item,
  surfaceRef,
  findReturnTarget,
  onClose,
  onStep,
  position,
}: {
  item: FeedItem;
  surfaceRef: RefObject<HTMLDivElement | null>;
  findReturnTarget: () => HTMLElement | null;
  onClose: () => void;
  onStep: (dir: Step) => void;
  position: string;
}) {
  const bodyRef = useRef<HTMLDivElement>(null);
  useStepKeys(surfaceRef, onStep);
  return (
    <StandingPanel
      identity="request-details"
      title="Request details"
      surfaceRef={surfaceRef}
      bodyRef={bodyRef}
      findReturnTarget={findReturnTarget}
      onClose={onClose}
      toolbar={
        <div className="flex items-start gap-2">
          <RequestSummary item={item} />
          <div className="-me-2 flex shrink-0 items-center">
            <span dir="ltr" className="text-label-small tabular-nums text-text-muted">
              {position}
            </span>
            <IconButton icon="keyboard_arrow_up" label="Previous" onClick={() => onStep(-1)} />
            <IconButton
              icon="keyboard_arrow_down"
              label="Next"
              onClick={() => onStep(1)}
              className="max-lg:ms-2"
            />
          </div>
        </div>
      }
      footer={<Hints />}
    >
      <RequestContent key={item.id} item={item} bodyRef={bodyRef} />
    </StandingPanel>
  );
}

function RequestSummary({ item }: { item: FeedItem }) {
  const failed = isFailed(item.status);
  return (
    <div className="min-w-0 flex-1">
      <div className="wrap-anywhere font-mono">{item.model}</div>
      <div className="mt-1 flex flex-wrap items-center gap-x-(--space-12) gap-y-(--space-2) text-body-small text-text-muted">
        <StatusLabel
          status={failed ? "error" : "ok"}
          label={failed ? "Failed" : "Completed"}
          className="whitespace-nowrap text-body-small"
        />
        <span className="min-w-0 wrap-anywhere">{item.providerName || item.provider}</span>
        <span className="whitespace-nowrap tabular-nums">
          {new Date(item.timestamp).toLocaleTimeString()}
        </span>
      </div>
    </div>
  );
}

function Hints() {
  return (
    <div className="flex w-full items-center gap-3 text-label-small text-text-muted">
      <span className="flex items-center gap-1">
        <Kbd>j</Kbd>
        <Kbd>k</Kbd> step
      </span>
      <span className="flex items-center gap-1">
        <Kbd>esc</Kbd> close
      </span>
      <span className="ms-auto">Live feed paused while open</span>
    </div>
  );
}

function useFreshScroll(
  contentRef: RefObject<HTMLElement | null>,
  bodyRef: RefObject<HTMLElement | null>,
) {
  const focusBody = useEffectEvent(() => bodyRef.current?.focus());
  useLayoutEffect(() => {
    const content = contentRef.current;
    bodyRef.current?.scrollTo(0, 0);
    return () => {
      if (content?.contains(document.activeElement)) focusBody();
    };
  }, [contentRef, bodyRef]);
}

type ContentNotSaved = "encrypted-endpoint" | "encrypted-combo";

const CONTENT_NOT_SAVED: Record<ContentNotSaved, string> = {
  "encrypted-endpoint":
    "This request went to an encrypted endpoint, so Regent didn't save the prompt, the reply or any error text.",
  "encrypted-combo":
    "This request's route contains an encrypted endpoint, so Regent didn't save the prompt, the reply or any error text.",
};

function whyContentIsMissing(item: FeedItem, detail: Raw | null, error: string | null) {
  if (detail) {
    const reason: ContentNotSaved | undefined = detail.contentNotSaved;
    return reason && CONTENT_NOT_SAVED[reason];
  }
  if (!item.logged)
    return "Request and response bodies aren't captured while request logging is off.";
  return error ?? "Loading request…";
}

function RequestContent({
  item,
  bodyRef,
}: {
  item: FeedItem;
  bodyRef: RefObject<HTMLElement | null>;
}) {
  const contentRef = useRef<HTMLDivElement>(null);
  useFreshScroll(contentRef, bodyRef);
  const [detail, setDetail] = useState<Raw | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    // Bodies exist only when request logging is on; unlogged rows show the route alone.
    if (!item.logged) return;
    let alive = true;
    fetch(`/api/usage/request-details/${encodeURIComponent(item.id)}`)
      .then((r) =>
        r.ok
          ? r.json()
          : Promise.reject(
              new Error(
                r.status === 404
                  ? "This request is no longer stored."
                  : "Couldn't load the request.",
              ),
            ),
      )
      .then((d) => alive && setDetail(d))
      .catch((e) => alive && setError(e.message));
    return () => {
      alive = false;
    };
  }, [item.id, item.logged]);

  const missing = whyContentIsMissing(item, detail, error);
  const stats = [
    { label: "Input", value: fmtCompact(item.inTokens) },
    { label: "Cached", value: item.cachedTokens ? fmtCompact(item.cachedTokens) : "—" },
    { label: "Output", value: fmtCompact(item.outTokens) },
    { label: "Credits", value: item.credits ? item.credits.toFixed(2) : "—" },
    { label: "Cost", value: item.cost ? fmtCost(item.cost) : "—" },
    { label: "First token", value: item.ttft != null ? `${(item.ttft / 1000).toFixed(2)}s` : "—" },
    { label: "Total", value: item.total != null ? `${(item.total / 1000).toFixed(1)}s` : "—" },
    {
      label: "Token saver",
      value: item.pxpipeSavedPct != null ? `−${item.pxpipeSavedPct}%` : "off",
    },
  ];

  return (
    <div ref={contentRef} className="space-y-6">
      <StatGrid items={stats} compactOnMobile />

      <RouteTrace key={item.traceId ?? item.id} traceId={item.traceId} />

      {detail && !missing ? (
        <SavedContent detail={detail} failed={isFailed(item.status)} />
      ) : (
        <p className="text-body-medium text-text-muted">{missing}</p>
      )}
    </div>
  );
}

function SavedContent({ detail, failed }: { detail: Raw; failed: boolean }) {
  return (
    <>
      {failed && detail.response?.error && (
        <div className="wrap-anywhere rounded-xl border border-danger-border bg-danger-soft px-4 py-3 text-body-medium text-danger-text">
          <Tag tone="danger" mono>
            {detail.response.status ?? "ERR"}
          </Tag>
          <InlineGap />
          {detail.response.error}
        </div>
      )}
      <div className="space-y-2">
        {detail.response?.thinking && <Thinking text={detail.response.thinking} />}
        <RegentHeaders headers={detail.request?.regentHeaders} />
        {SECTIONS.map((s, i) => (
          <Section
            key={s.key}
            title={s.title}
            hint={s.hint}
            value={s.key === "request" ? withoutRegentHeaders(detail.request) : detail[s.key]}
            defaultOpen={i === 0 || i === 3}
          />
        ))}
      </div>
    </>
  );
}

function Section({
  title,
  hint,
  value,
  defaultOpen,
}: {
  title: string;
  hint: string;
  value: unknown;
  defaultOpen?: boolean;
}) {
  const [open, setOpen] = useState(!!defaultOpen);
  const empty =
    value == null || (typeof value === "object" && Object.keys(value as object).length === 0);
  const text = empty ? "" : JSON.stringify(value, null, 2);
  return (
    <CodeBlock
      inset
      title={
        <button
          type="button"
          onClick={() => setOpen(!open)}
          aria-expanded={open}
          className="flex min-h-(--ui-target) items-center gap-2 text-start"
        >
          <Icon
            name={open ? "expand_more" : "chevron_right"}
            size={18}
            className="text-text-subtle"
          />
          <span>{title}</span>
          <span className="hidden text-body-small text-text-subtle sm:inline">{hint}</span>
        </button>
      }
      actions={
        !empty && (
          <span className="text-body-small tabular-nums text-text-subtle">
            {fmtCompact(text.length)} chars
          </span>
        )
      }
      copy={empty ? undefined : text}
      text={open && !empty ? text : undefined}
      label={title}
      preClassName="max-h-80"
      className="rounded-xl"
    >
      {open && empty ? (
        <p className="px-(--space-16) py-(--space-12) text-body-small text-text-muted">
          Not captured.
        </p>
      ) : undefined}
    </CodeBlock>
  );
}

// Shown in their own block above, so keep them out of the raw request JSON.
function withoutRegentHeaders(request: Raw | undefined) {
  if (!request) return request;
  const { regentHeaders: _omit, ...rest } = request;
  return rest;
}

function RegentHeaders({ headers }: { headers?: Record<string, string> }) {
  const entries = headers ? Object.entries(headers) : [];
  return (
    <div className="overflow-hidden rounded-xl border border-border">
      <div className="flex items-baseline gap-2 px-4 py-2.5 text-label-medium">
        Regent headers
        <span className="hidden text-body-small text-text-subtle sm:inline">
          control headers your tool sent
        </span>
      </div>
      <div className="border-t border-border bg-bg-alt px-4 py-3">
        {entries.length === 0 ? (
          <p className="text-body-small text-text-muted">None sent.</p>
        ) : (
          <dl dir="ltr" className="text-start text-code">
            {entries.map(([k, v]) => (
              <div key={k} className="flex gap-3">
                <dt className="shrink-0 text-text-muted">{k}</dt>
                <dd className="min-w-0 break-all">{v}</dd>
              </div>
            ))}
          </dl>
        )}
      </div>
    </div>
  );
}

function Thinking({ text }: { text: string }) {
  return (
    <div className="rounded-xl border border-border bg-bg-alt px-4 py-3">
      <Eyebrow className="mb-1">Thinking</Eyebrow>
      <p className="running-text whitespace-pre-wrap text-body-medium text-text-muted">{text}</p>
    </div>
  );
}
