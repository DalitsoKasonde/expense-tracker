"use client";

import { useSession } from "next-auth/react";
import { useCallback, useEffect, useMemo, useState } from "react";
import { AddEntryButton } from "@/components/add-entry-button";
import {
  EmptyState,
  FormDialog,
  LoadingSkeleton,
  PageHeader,
  PageShell,
  SavingsGoalCard,
} from "@/components/ui";
import { useApiCall } from "@/lib/client-api";
import { useEntriesChanged } from "@/lib/entries-bus";
import { useUserCurrency } from "@/lib/use-user-currency";
import { localDate } from "@/lib/date-terms";

type SavingsGroup = {
  id: string;
  accountId: string;
  name: string;
  isShareoutGroup: boolean;
  targetMinor?: number | null;
  currentBalance: number;
};

type Account = {
  id: string;
  name: string;
  currency: string;
};

function toMinor(value: string) {
  return Math.round((Number.parseFloat(value || "0") || 0) * 100);
}

export default function GoalsPage() {
  const apiCall = useApiCall();
  const sessionLoading = useSession().status === "loading";
  const { currency } = useUserCurrency();
  const [groups, setGroups] = useState<SavingsGroup[]>([]);
  const [accounts, setAccounts] = useState<Account[]>([]);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [createOpen, setCreateOpen] = useState(false);
  const [status, setStatus] = useState("");
  const [form, setForm] = useState({ name: "", target: "", alreadySaved: "" });

  const loadData = useCallback(async () => {
    const [loadedGroups, loadedAccounts] = await Promise.all([
      apiCall<SavingsGroup[]>("/v1/savings-groups"),
      apiCall<Account[]>("/v1/accounts"),
    ]);
    setGroups((loadedGroups ?? []).filter((group) => !group.isShareoutGroup));
    setAccounts(loadedAccounts ?? []);
  }, [apiCall]);

  useEffect(() => {
    // Asked before the session is known, the API refuses, and the refusal would
    // stay on the page above the goals that load a moment later.
    if (sessionLoading) return;
    void loadData()
      .catch((error) => setStatus(error instanceof Error ? error.message : "Failed to load savings goals"))
      .finally(() => setLoading(false));
  }, [loadData, sessionLoading]);

  // A transfer into a goal's savings account (e.g. via "Transfer money" above,
  // or any "Add entry" trigger elsewhere in the app) should update progress
  // here without a manual reload.
  useEntriesChanged(() => {
    void loadData().catch((error) => setStatus(error instanceof Error ? error.message : "Failed to load savings goals"));
  });

  const accountCurrencies = useMemo(
    () => new Map(accounts.map((account) => [account.id, account.currency])),
    [accounts],
  );

  async function createGoal(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const targetMinor = toMinor(form.target);
    if (targetMinor <= 0) {
      setStatus("Enter a target greater than zero.");
      return;
    }
    const openingContributionMinor = toMinor(form.alreadySaved);
    if (openingContributionMinor < 0) {
      setStatus("Amount already saved cannot be negative.");
      return;
    }

    setSaving(true);
    setStatus("");
    try {
      await apiCall<SavingsGroup>("/v1/savings-groups", {
        method: "POST",
        body: {
          name: form.name,
          targetMinor,
          openingContributionMinor,
          isShareoutGroup: false,
          cycleStart: localDate(),
          cycleLengthMonths: 12,
          currency,
        },
      });
      setCreateOpen(false);
      setForm({ name: "", target: "", alreadySaved: "" });
      await loadData();
      setStatus(
        openingContributionMinor > 0
          ? "Savings goal created with what you had already saved."
          : "Savings goal created. Transfer money into its account to make progress.",
      );
    } catch (error) {
      setStatus(error instanceof Error ? error.message : "Failed to create savings goal");
    } finally {
      setSaving(false);
    }
  }

  return (
    <PageShell>
      <PageHeader
        eyebrow="Plan"
        title="Savings goals"
        subtitle="Create personal targets and track how close you are to reaching them."
        // With no goals yet the empty state carries the call to action, so the
        // header button would just be a second place to click for one thing.
        actions={
          groups.length ? (
            <button type="button" className="btn btn-primary" onClick={() => setCreateOpen(true)}>
              New goal
            </button>
          ) : null
        }
      />

      <div className="infoCallout flex flex-wrap items-center justify-between gap-3 rounded-lg border border-outline bg-primary-softer p-4">
        <p className="text-sm text-on-surface-soft">To fund a goal, transfer money into the savings account created for it.</p>
        <AddEntryButton className="btn btn-ghost">Transfer money</AddEntryButton>
      </div>

      {status ? <p className="statusText">{status}</p> : null}
      {loading ? <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3"><LoadingSkeleton className="h-32" /><LoadingSkeleton className="h-32" /></div> : null}
      {!loading && groups.length === 0 ? (
        <EmptyState
          title="No personal goals yet"
          description="Create a goal for an emergency fund, school fees, travel, or anything else you are saving toward."
          action={<button type="button" className="btn btn-primary" onClick={() => setCreateOpen(true)}>Create your first goal</button>}
        />
      ) : null}
      {groups.length ? (
        <section className="grid gap-4 md:grid-cols-2 xl:grid-cols-3" aria-label="Savings goals">
          {groups.map((goal) => (
            <SavingsGoalCard
              key={goal.id}
              name={goal.name}
              currentMinor={goal.currentBalance}
              targetMinor={goal.targetMinor ?? 0}
              currency={accountCurrencies.get(goal.accountId) ?? currency}
            />
          ))}
        </section>
      ) : null}

      <FormDialog
        open={createOpen}
        title="Create savings goal"
        description="Expenses will create a dedicated savings account for this target."
        submitLabel="Create goal"
        pending={saving}
        error={status && !status.startsWith("Savings goal created") ? status : undefined}
        onSubmit={createGoal}
        onClose={() => setCreateOpen(false)}
      >
        <div className="grid gap-4">
          <div className="field">
            <label htmlFor="goalName">Goal name</label>
            <input id="goalName" value={form.name} onChange={(event) => setForm((current) => ({ ...current, name: event.target.value }))} placeholder="Emergency fund" required />
          </div>
          <div className="field">
            <label htmlFor="goalTarget">Target ({currency})</label>
            <input id="goalTarget" type="number" min="0.01" step="0.01" value={form.target} onChange={(event) => setForm((current) => ({ ...current, target: event.target.value }))} placeholder="0.00" required />
          </div>
          <div className="field">
            <label htmlFor="goalAlreadySaved">Amount already saved (optional)</label>
            <input
              id="goalAlreadySaved"
              type="number"
              min="0"
              step="0.01"
              value={form.alreadySaved}
              onChange={(event) => setForm((current) => ({ ...current, alreadySaved: event.target.value }))}
              placeholder="0.00"
              aria-describedby="goalAlreadySavedHint"
            />
            <span className="muted" id="goalAlreadySavedHint">
              Starts the goal at what you have already put aside, without taking money out of any cash account.
            </span>
          </div>
        </div>
      </FormDialog>
    </PageShell>
  );
}
