"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { useNotificationStore as useNotificationStoreJs } from "@/store/notificationStore";

export type Strategy = "fallback" | "round-robin" | "per-chat" | "smart" | "fusion";
export type SmartPolicy = "smart" | "strict" | "per-turn";
/** One label per strategy, used by the list and the detail alike. */
export const STRATEGY_LABEL: Record<Strategy, string> = {
  fallback: "In order",
  "round-robin": "Take turns",
  "per-chat": "Per chat",
  smart: "Smart",
  fusion: "Ask all",
};
export const STRATEGIES = Object.keys(STRATEGY_LABEL) as Strategy[];
export interface Combo {
  id: string;
  name: string;
  kind: string | null;
  models: string[];
  shadows: string | null;
}
export interface ComboSettings {
  fallbackStrategy?: Strategy;
  stickAfterFallback?: boolean;
  judgeModel?: string;
  fusionTuning?: unknown;
  /** Smart strategy: System One model that ranks the steps (none = steps in order). */
  routerModel?: string;
  smartPolicy?: SmartPolicy;
  /** Smart strategy: how sure the router must be to move a conversation (0.5–0.99). */
  confidenceThreshold?: number;
}
interface Stored {
  combos: Combo[];
  strategies: Record<string, ComboSettings>;
}
interface UnsavedSettings {
  comboId: string;
  patch: ComboSettings;
}
export interface StepReadiness {
  state: "ready" | "cooling" | "off" | "combo" | "unknown";
  provider?: string;
  endpointName?: string;
  prompts?: "encrypted" | "readable";
  accounts: number;
  ready: number;
  until: string | null;
}

type Notify = {
  getState: () => {
    error: (m: string) => void;
    success: (m: string) => void;
    warning: (m: string) => void;
  };
};
export const notify = () => (useNotificationStoreJs as unknown as Notify).getState();

async function json(path: string, init?: RequestInit) {
  const res = await fetch(path, {
    ...init,
    headers: init?.body ? { "Content-Type": "application/json" } : undefined,
    cache: "no-store",
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `Request failed (${res.status})`);
  return data;
}

const undefinedAsNull = (_key: string, value: unknown) => (value === undefined ? null : value);

function withCombo({ combos, strategies }: Stored, id: string, saved: Partial<Combo>): Stored {
  return { combos: combos.map((c) => (c.id === id ? { ...c, ...saved } : c)), strategies };
}

function withSettings(stored: Stored, id: string, settings: ComboSettings): Stored {
  const combo = stored.combos.find((c) => c.id === id);
  if (!combo) return stored;
  return { ...stored, strategies: { ...stored.strategies, [combo.name]: settings } };
}

function withoutSettings({ combos, strategies }: Stored, name: string): Stored {
  const { [name]: _removed, ...others } = strategies;
  return { combos, strategies: others };
}

const READINESS_MS = 15_000;

/** Combos (LLM kind only), their per-combo routing settings, and live step readiness. */
export function useCombos() {
  const [stored, setStored] = useState<Stored | null>(null);
  const [unsaved, setUnsaved] = useState<UnsavedSettings[]>([]);
  const lastSaves = useRef(new Map<string, Promise<void>>());
  const [globalStrategy, setGlobalStrategy] = useState<Strategy>("fallback");
  const [readiness, setReadiness] = useState<Record<string, StepReadiness>>({});
  const [loading, setLoading] = useState(true);
  const [loadFailed, setLoadFailed] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const [c, s] = await Promise.all([json("/api/combos"), json("/api/settings")]);
      setStored({
        combos: (c.combos as Combo[]).filter((x) => !x.kind || x.kind === "llm"),
        strategies: s.comboStrategies || {},
      });
      setGlobalStrategy((s.comboStrategy as Strategy) || "fallback");
      setLoadFailed(false);
    } catch {
      setLoadFailed(true);
    } finally {
      setLoading(false);
    }
  }, []);

  const loadReadiness = useCallback(async () => {
    try {
      setReadiness((await json("/api/combos/readiness")).steps || {});
    } catch {
      /* keep the last known readiness */
    }
  }, []);

  const loadAll = useCallback(() => {
    void load();
    void loadReadiness();
  }, [load, loadReadiness]);

  useEffect(() => {
    const first = setTimeout(loadAll, 0);
    const t = setInterval(() => !document.hidden && void loadReadiness(), READINESS_MS);
    return () => {
      clearTimeout(first);
      clearInterval(t);
    };
  }, [loadAll, loadReadiness]);

  const updateStored = (change: (current: Stored) => Stored) =>
    setStored((current) => current && change(current));

  const saveSettings = async ({ comboId, patch }: UnsavedSettings) => {
    try {
      const settings: ComboSettings = await json(`/api/combos/${comboId}/routing`, {
        method: "PATCH",
        body: JSON.stringify(patch, undefinedAsNull),
      });
      updateStored((current) => withSettings(current, comboId, settings));
      void loadReadiness();
    } catch (e) {
      notify().error((e as Error).message);
    }
  };

  const setSettings = ({ id }: Combo, patch: ComboSettings) => {
    const change: UnsavedSettings = { comboId: id, patch };
    setUnsaved((all) => [...all, change]);
    const previous = lastSaves.current.get(id) ?? Promise.resolve();
    const save = previous
      .then(() => saveSettings(change))
      .then(() => setUnsaved((all) => all.filter((other) => other !== change)));
    lastSaves.current.set(id, save);
  };

  const settingsFor = ({ id, name }: Combo) =>
    unsaved
      .filter(({ comboId }) => comboId === id)
      .reduce<ComboSettings>(
        (settings, { patch }) => ({ ...settings, ...patch }),
        stored?.strategies[name] ?? {},
      );

  const warn = (data: { warning?: { model: string } }, name: string) => {
    if (data.warning)
      notify().warning(
        `"${name}" is also a model name (${data.warning.model}); requests for it now go through this combo. Use combo/${name} to always mean the combo.`,
      );
  };

  return {
    combos: stored?.combos ?? null,
    readiness,
    loading,
    failed: !stored && loadFailed,
    retry: loadAll,
    settingsFor,
    strategyOf: (combo: Combo): Strategy => settingsFor(combo).fallbackStrategy || globalStrategy,
    setSettings,
    create: async (name: string, models: string[]) => {
      const { warning, ...created } = await json("/api/combos", {
        method: "POST",
        body: JSON.stringify({ name, models }),
      });
      warn({ warning }, name);
      const combo: Combo = { ...created, shadows: warning?.model ?? null };
      updateStored((current) => ({ ...current, combos: [...current.combos, combo] }));
      void loadReadiness();
    },
    update: async (id: string, patch: Pick<Combo, "models">) => {
      await json(`/api/combos/${id}`, { method: "PUT", body: JSON.stringify(patch) });
      updateStored((current) => withCombo(current, id, patch));
      void loadReadiness();
    },
    rename: async ({ id, name: oldName }: Combo, name: string) => {
      const data = await json(`/api/combos/${id}`, {
        method: "PUT",
        body: JSON.stringify({ name }),
      });
      warn(data, name);
      updateStored((current) => {
        const renamed = withCombo(current, id, { name, shadows: data.warning?.model ?? null });
        const settings = current.strategies[oldName];
        return settings ? withSettings(withoutSettings(renamed, oldName), id, settings) : renamed;
      });
      void loadReadiness();
    },
    remove: async (c: Combo) => {
      await json(`/api/combos/${c.id}`, { method: "DELETE" });
      updateStored((current) => ({
        ...withoutSettings(current, c.name),
        combos: current.combos.filter(({ id }) => id !== c.id),
      }));
    },
  };
}

export type CombosApi = ReturnType<typeof useCombos>;
