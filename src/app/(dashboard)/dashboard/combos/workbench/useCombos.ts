"use client";

import { useCallback, useEffect, useState } from "react";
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
export interface StepReadiness {
  state: "ready" | "cooling" | "off" | "combo" | "unknown";
  provider?: string;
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

const READINESS_MS = 15_000;

/** Combos (LLM kind only), their per-combo routing settings, and live step readiness. */
export function useCombos() {
  const [combos, setCombos] = useState<Combo[] | null>(null);
  const [strategies, setStrategies] = useState<Record<string, ComboSettings>>({});
  const [globalStrategy, setGlobalStrategy] = useState<Strategy>("fallback");
  const [readiness, setReadiness] = useState<Record<string, StepReadiness>>({});
  const [loading, setLoading] = useState(true);
  const [loadFailed, setLoadFailed] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const [c, s] = await Promise.all([json("/api/combos"), json("/api/settings")]);
      setCombos((c.combos as Combo[]).filter((x) => !x.kind || x.kind === "llm"));
      setStrategies(s.comboStrategies || {});
      setGlobalStrategy((s.comboStrategy as Strategy) || "fallback");
      setLoadFailed(false);
    } catch (e) {
      setLoadFailed(true);
      throw e;
    } finally {
      setLoading(false);
    }
  }, []);

  const refresh = () => load().catch((e: Error) => notify().error(e.message));

  const loadReadiness = useCallback(async () => {
    try {
      setReadiness((await json("/api/combos/readiness")).steps || {});
    } catch {
      /* keep the last known readiness */
    }
  }, []);

  const loadAll = useCallback(() => {
    load().catch(() => {});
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

  const saveStrategies = async (next: Record<string, ComboSettings>) => {
    const prev = strategies;
    setStrategies(next);
    try {
      await json("/api/settings", {
        method: "PATCH",
        body: JSON.stringify({ comboStrategies: next }),
      });
    } catch (e) {
      setStrategies(prev);
      notify().error((e as Error).message);
    }
  };

  const warn = (data: { warning?: { model: string } }, name: string) => {
    if (data.warning)
      notify().warning(
        `"${name}" is also a model name (${data.warning.model}); requests for it now go through this combo. Use combo/${name} to always mean the combo.`,
      );
  };

  return {
    combos,
    strategies,
    globalStrategy,
    readiness,
    loading,
    failed: !combos && loadFailed,
    retry: loadAll,
    settingsFor: (name: string): ComboSettings => strategies[name] || {},
    strategyOf: (name: string): Strategy => strategies[name]?.fallbackStrategy || globalStrategy,
    setSettings: (name: string, patch: ComboSettings) => {
      const merged = { ...(strategies[name] || {}), ...patch };
      const next = { ...strategies, [name]: merged };
      return saveStrategies(next);
    },
    create: async (name: string, models: string[]) => {
      const data = await json("/api/combos", {
        method: "POST",
        body: JSON.stringify({ name, models }),
      });
      warn(data, name);
      await refresh();
      void loadReadiness();
      return data as Combo;
    },
    update: async (id: string, patch: Partial<Combo>) => {
      const data = await json(`/api/combos/${id}`, { method: "PUT", body: JSON.stringify(patch) });
      if (patch.name) warn(data, patch.name);
      await refresh();
      void loadReadiness();
      return data as Combo;
    },
    remove: async (c: Combo) => {
      await json(`/api/combos/${c.id}`, { method: "DELETE" });
      if (strategies[c.name]) {
        const next = { ...strategies };
        delete next[c.name];
        await saveStrategies(next);
      }
      await refresh();
    },
  };
}

export type CombosApi = ReturnType<typeof useCombos>;
