"use client";

import { useState } from "react";
import { Button, Icon } from "@/ui";
import { ModelSelectModal } from "@/shared/components";
import { Dialog } from "@/ui";
import { bodyFor, settingsUrl, withV1 } from "./specs";
import { useConnectContext } from "./useConnectContext";


type Tool = { id: string; name: string };
type Row = Tool & { ok?: boolean; error?: string };

/** Point every listed tool at regent in one go: this machine, first active key, one model. */
export function ConnectAll({ connectable, onClose, onDone }: { connectable: Tool[]; onClose: () => void; onDone: () => Promise<void> }) {
  const ctx = useConnectContext();
  const [model, setModel] = useState("");
  const [picking, setPicking] = useState(false);
  const [running, setRunning] = useState(false);
  const [rows, setRows] = useState<Row[] | null>(null);
  const tools: Row[] = rows ?? connectable;
  const local = ctx.endpoints[0]?.url ?? "";

  const run = async () => {
    const current: Row[] = [...connectable];
    setRows(connectable);
    setRunning(true);
    for (const [i, t] of connectable.entries()) {
      try {
        const res = await fetch(settingsUrl(t.id), {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(bodyFor(t.id, { baseUrl: withV1(local), apiKey: "", models: [model] })),
        });
        const data = await res.json().catch(() => ({}));
        current[i] = res.ok ? { ...t, ok: true } : { ...t, ok: false, error: data.error?.message || data.error || `HTTP ${res.status}` };
      } catch (e) {
        current[i] = { ...t, ok: false, error: (e as Error).message };
      }
      setRows([...current]);
    }
    await onDone();
    setRunning(false);
  };

  return (
    <Dialog
      open
      identity="connect-all"
      onClose={running ? () => {} : onClose}
      dismissible={!running}
      title={`Connect ${tools.length} tool${tools.length === 1 ? "" : "s"}`}
      footer={
        rows && !running ? (
          <Button variant="primary" icon="check" onClick={onClose}>
            Done
          </Button>
        ) : (
          <>
            <Button variant="ghost" onClick={onClose} disabled={running}>
              Cancel
            </Button>
            <Button variant="primary" icon="bolt" loading={running} disabled={!model || !local} onClick={() => void run()}>
              Connect all
            </Button>
          </>
        )
      }
    >
      <div className="space-y-4">
        <p className="text-text-muted">
          Each tool gets this machine&rsquo;s address, your first active key and the model below. A backup of every file is kept, and you can change each tool afterwards.
        </p>
        <div className="flex items-center justify-between gap-3">
          <div className="min-w-0">
            <div className="text-[13px] font-medium">Model</div>
            <div className="truncate font-mono text-[12px] text-text-muted">{model || "Pick a model or combo"}</div>
          </div>
          <Button size="sm" icon="swap_horiz" disabled={running} onClick={() => setPicking(true)}>
            {model ? "Change" : "Choose"}
          </Button>
        </div>
        <ul className="space-y-1">
          {tools.map((t) => {
            const pending = t.ok === undefined;
            return (
              <li key={t.id} className="flex flex-wrap items-center gap-x-2 text-[13px]">
                <Icon
                  name={pending ? "radio_button_unchecked" : t.ok ? "check_circle" : "error"}
                  size={16}
                  filled={!pending}
                  className={pending ? "text-text-subtle" : t.ok ? "text-success-text" : "text-danger-text"}
                />
                <span>{t.name}</span>
                {!pending && <span className="sr-only">{t.ok ? "Connected" : "Failed"}</span>}
                {t.error && <span className="basis-full pl-6 text-[12px] text-danger-text wrap-anywhere">{t.error}</span>}
              </li>
            );
          })}
        </ul>
      </div>
      {picking && (
        <ModelSelectModal isOpen onClose={() => setPicking(false)} title="Model for all tools" closeOnSelect onSelect={(m: { value?: string }) => m?.value && setModel(m.value)} />
      )}
    </Dialog>
  );
}
