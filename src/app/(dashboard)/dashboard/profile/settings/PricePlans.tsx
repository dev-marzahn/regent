"use client";

import { useState } from "react";
import {
  Button,
  ConfirmDialog,
  ResultNote,
  SettingRow,
  SettingRowSkeleton,
  SettingsSection,
} from "@/ui";
import { useEditorRequests } from "@/ui/EditorFooter";
import {
  DEFAULT_PLAN_ID,
  PlanDialog,
  PlanEditor,
  planSummary,
  usePricePlans,
  type PricePlan,
} from "@/ui/pricing/PricePlan";
import { notify } from "./useSettings";

/**
 * Settings → Customer pricing: the default plan (keys without one) and the named plans.
 * Keys pick their plan on Endpoint & Key.
 */
export function PricePlans() {
  const { list, save, remove } = usePricePlans();
  const [editing, setEditing] = useState<null | { id: string | null; plan: PricePlan | null }>(
    null,
  );
  const [deleting, setDeleting] = useState<null | { id: string; name: string; keys: number }>(null);
  const { busy, error: deleteError, run } = useEditorRequests();
  const [lastTriedId, setLastTriedId] = useState<string | null>(null);
  const named = Object.entries(list?.plans ?? {}).filter(([id]) => id !== DEFAULT_PLAN_ID);
  const keysOn = (id: string) => Object.values(list?.keyPlans ?? {}).filter((p) => p === id).length;
  const deletePlan = async (id: string) => {
    setLastTriedId(id);
    await run(
      "remove",
      () => remove(id),
      () => notify().success("Plan deleted"),
    );
    setDeleting(null);
  };

  return (
    <SettingsSection id="pricing" icon="sell" title="Customer pricing">
      {!list ? (
        <SettingRowSkeleton />
      ) : (
        <>
          <SettingRow
            stack
            title="Default plan"
            hint="What keys without a plan of their own are charged. Cost comes from Pricing; charge is what the customer pays, recorded with each request."
          >
            <PlanEditor
              key={JSON.stringify(list.plans[DEFAULT_PLAN_ID])}
              initial={list.plans[DEFAULT_PLAN_ID] ?? null}
              fixedName="Default"
              resolved={list.resolved}
              saveLabel="Save default plan"
              onSave={async (p) => {
                await save(DEFAULT_PLAN_ID, p);
                notify().success("Default plan saved");
              }}
            />
          </SettingRow>
          <SettingRow
            stack
            title="Plans"
            hint="Reusable tiers such as Starter or Pro. Editing one changes the price for every key on it."
          >
            <div className="space-y-2">
              {named.length === 0 && (
                <div className="text-[12px] text-text-muted">No plans yet.</div>
              )}
              <div className="divide-y divide-border-subtle">
                {named.map(([id, p]) => (
                  <div key={id}>
                    <SettingRow
                      title={<span className="wrap-anywhere">{p.name}</span>}
                      hint={`${planSummary(p)} · ${keysOn(id)} key${keysOn(id) === 1 ? "" : "s"}`}
                    >
                      <div className="flex gap-(--space-8)">
                        <Button variant="ghost" onClick={() => setEditing({ id, plan: p })}>
                          Edit
                        </Button>
                        <Button
                          variant="ghost"
                          onClick={() => setDeleting({ id, name: p.name, keys: keysOn(id) })}
                        >
                          Delete
                        </Button>
                      </div>
                    </SettingRow>
                    <ResultNote
                      className="mb-(--space-12)"
                      result={
                        deleteError && lastTriedId === id
                          ? { tone: "danger", text: deleteError }
                          : null
                      }
                    />
                  </div>
                ))}
              </div>
              <Button
                variant="secondary"
                icon="add"
                className="max-md:w-full"
                onClick={() => setEditing({ id: null, plan: null })}
              >
                New plan
              </Button>
            </div>
          </SettingRow>
        </>
      )}

      {editing && (
        <PlanDialog
          title={editing.id ? `Plan "${editing.plan?.name ?? ""}"` : "New plan"}
          initial={editing.plan}
          resolved={list?.resolved}
          onClose={() => setEditing(null)}
          onSave={async (p) => {
            await save(editing.id, p);
            notify().success("Plan saved");
          }}
        />
      )}
      <ConfirmDialog
        open={!!deleting}
        onClose={() => setDeleting(null)}
        title={`Delete ${deleting?.name ?? ""}?`}
        message={
          deleting?.keys
            ? `${deleting.keys} key${deleting.keys === 1 ? " moves" : "s move"} to the default plan. Past charges don't change.`
            : "No key uses it. Past charges don't change."
        }
        confirmText="Delete plan"
        loading={!!busy}
        onConfirm={() => {
          if (deleting) void deletePlan(deleting.id);
        }}
      />
    </SettingsSection>
  );
}
