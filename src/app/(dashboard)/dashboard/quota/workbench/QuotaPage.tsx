"use client";

import { useRouter } from "next/navigation";
import { AddButton, EmptyState } from "@/ui";
import { LoadFailed } from "../../LoadFailed";
import { QuotaWorkbench } from "./QuotaWorkbench";
import { useQuota } from "./useQuota";

export function QuotaPage({ initial }: { initial: Record<string, unknown>[] | null }) {
  const q = useQuota(initial);
  const router = useRouter();
  if (!q.accounts && q.listFailed)
    return (
      <LoadFailed
        title="Couldn't load your accounts"
        loading={q.listing}
        onRetry={() => void q.refreshDue()}
        className="p-8"
      />
    );
  if (q.accounts && !q.accounts.length)
    return (
      <EmptyState
        variant="empty"
        icon="data_usage"
        title="No accounts report quota yet"
        className="mx-auto w-full max-w-4xl p-8"
        action={
          <AddButton onClick={() => router.push("/dashboard/providers")}>
            Connect an account
          </AddButton>
        }
      >
        Connect a Claude, Codex, Antigravity, Kiro or Copilot account to see its limits here.
      </EmptyState>
    );
  return (
    <QuotaWorkbench
      accounts={q.accounts ?? []}
      loading={!q.accounts}
      actions={q}
      onRefreshAll={q.refreshAll}
      listFailed={q.listFailed}
      listing={q.listing}
      onRetryList={() => void q.refreshDue()}
    />
  );
}
