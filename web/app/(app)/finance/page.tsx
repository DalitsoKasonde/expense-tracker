"use client";

import Link from "next/link";
import { useEffect, useMemo, useRef, useState } from "react";
import { useSession } from "next-auth/react";
import { useApiCall } from "@/lib/client-api";
import { belongsTo, getPendingTransactions } from "@/lib/offline-db";
import { useUserCurrency } from "@/lib/use-user-currency";
import { useUnifiedDashboard } from "@/lib/use-unified-dashboard";
import { LoggingGapBanner } from "@/components/logging-gap-banner";
import { useEntriesChanged } from "@/lib/entries-bus";
import { adaptSavingsGoals, outstandingLiabilityAccounts, type SavingsGoal } from "@/lib/dashboard-adapters";
import { formatMoney } from "@/lib/format-money";
import { buildNextSteps } from "@/lib/next-steps";
import {
  AccountCard,
  Button,
  buttonClass,
  ChartCard,
  EmptyState,
  LoadingSkeleton,
  MetricCard,
  PageHeader,
  PageShell,
  SavingsGoalCard,
  TransactionRow,
  type TransactionRowData,
} from "@/components/ui";
import { AddEntryButton } from "@/components/add-entry-button";

type InsightSummary = {
  currency?: string;
  freeCashFlow: number;
  netWorthChange: number;
  wealthBuildRateBps?: number | null;
  debtRemaining: number;
  interestLeakageBps?: number | null;
  borrowedDependencyBps?: number | null;
  alerts: string[];
};

type SavingsGroupResponse = {
  id: string;
  accountId: string;
  name: string;
  isShareoutGroup: boolean;
  targetMinor?: number | null;
  contributedMinor?: number;
  currentBalance?: number;
};

type OnboardingStatus = {
  completed: boolean;
  interests: string[];
};

export default function FinancePage() {
  const { data: session } = useSession();
  const apiCall = useApiCall();
  const apiCallRef = useRef(apiCall);
  apiCallRef.current = apiCall;
  const { data, loading: dashboardLoading, error: dashboardError, reload: reloadDashboard } = useUnifiedDashboard();
  const { currency: reportingCurrency, loading: currencyLoading } = useUserCurrency();
  const [transactions, setTransactions] = useState<TransactionRowData[]>([]);
  const [insights, setInsights] = useState<InsightSummary | null>(null);
  const [groups, setGroups] = useState<SavingsGroupResponse[]>([]);
  const [onboardingInterests, setOnboardingInterests] = useState<string[]>([]);
  const [secondaryLoading, setSecondaryLoading] = useState(true);
  const [secondaryNonce, setSecondaryNonce] = useState(0);

  useEffect(() => {
    if (!session?.accessToken) {
      setSecondaryLoading(false);
      return;
    }
    if (currencyLoading) return;
    let ignore = false;
    async function loadSupportingData() {
      setSecondaryLoading(true);
      const api = apiCallRef.current;
      // Each fetch degrades independently: on a lossy link one failed call must
      // not blank out the whole page or leave an unhandled rejection. Missing
      // data simply renders as an empty section until the next reload.
      const [recent, insightResult, groupResult, onboarding, pending] = await Promise.all([
        api<TransactionRowData[]>("/v1/transactions?limit=5").catch(() => null),
        api<InsightSummary>(`/v1/dashboard/insights?currency=${encodeURIComponent(reportingCurrency)}`).catch(() => null),
        api<SavingsGroupResponse[]>("/v1/savings-groups").catch(() => []),
        api<OnboardingStatus>("/v1/onboarding/status").catch(() => null),
        getPendingTransactions().catch(() => []),
      ]);
      if (ignore) return;
      const pendingRows: TransactionRowData[] = pending.filter((item) => belongsTo(item, session?.user?.id)).map((item) => ({
        id: item.id,
        transactionDate: item.payload.transactionDate,
        entryKind: item.payload.entryKind,
        amount: item.payload.amount,
        currency: item.payload.currency,
        note: item.payload.note,
        isPending: true,
      }));
      setTransactions([...pendingRows, ...(recent ?? [])].slice(0, 5));
      setInsights(insightResult);
      setGroups(groupResult ?? []);
      setOnboardingInterests(onboarding?.interests ?? []);
      setSecondaryLoading(false);
    }
    void loadSupportingData();
    return () => { ignore = true; };
  }, [session?.accessToken, session?.user?.id, secondaryNonce, currencyLoading, reportingCurrency]);

  // Saving an entry anywhere in the app (including from the sidebar/bottom
  // nav, which live outside this page) should be reflected here without a
  // manual reload.
  useEntriesChanged(() => {
    reloadDashboard();
    setSecondaryNonce((nonce) => nonce + 1);
  });

  const currency = data?.currency || "ZMW";
  const goals: SavingsGoal[] = useMemo(
    () => adaptSavingsGoals(groups, data?.accountBalances ?? [], currency),
    [currency, data?.accountBalances, groups],
  );

  if (dashboardLoading || secondaryLoading) {
    return <PageShell><LoadingSkeleton className="h-24" /><div className="grid gap-6 md:grid-cols-3"><LoadingSkeleton className="h-40" /><LoadingSkeleton className="h-40" /><LoadingSkeleton className="h-40" /></div><LoadingSkeleton className="h-80" /></PageShell>;
  }

  if (!data) {
    return <PageShell><EmptyState title="Dashboard unavailable" description={dashboardError || "We could not load your financial overview. Please check your connection and try again."} action={<Button onClick={() => { reloadDashboard(); setSecondaryNonce((nonce) => nonce + 1); }}>Try again</Button>} /></PageShell>;
  }

  // The API serialises empty collections as [] now, but an older build or a
  // partial/cached payload can still surface null here; guarding keeps a single
  // missing field from throwing during render and blanking the whole page.
  const accountBalances = data.accountBalances ?? [];
  // The API's netCashFlow also takes off savings, investments and debt payments,
  // so it does not match a card that says income minus expenses.
  const leftAfterSpending = data.income - data.expense;
  const assets = data.assets ?? [];
  const savingsGroupAccountIds = new Set(groups.map((group) => group.accountId));
  const visibleAccountBalances = accountBalances.filter((account) => !savingsGroupAccountIds.has(account.accountId));
  const assetAccounts = visibleAccountBalances.filter((account) => account.accountClass !== "liability");
  const liabilityAccounts = outstandingLiabilityAccounts(accountBalances);
  // Loaded separately from the dashboard, so only used when it describes the
  // same currency: every figure here is labelled with the dashboard's.
  const matchingInsights = insights?.currency === currency ? insights : null;
  const freeCashFlow = matchingInsights?.freeCashFlow ?? data.freeCashFlow;
  const alerts = matchingInsights?.alerts ?? [];
  const setupTasks = buildNextSteps({
    interests: onboardingInterests,
    hasLiabilityAccount: accountBalances.some((account) => account.accountClass === "liability"),
    hasStock: assets.some((asset) => asset.assetClass === "stock"),
    hasBond: assets.some((asset) => asset.assetClass === "bond"),
    accountCount: accountBalances.length,
    goalCount: goals.length,
    incomeMinor: data.income,
    expenseMinor: data.expense,
    redemptionsDue: data.redemptionsDue,
  });

  return (
    <PageShell>
      <PageHeader
        eyebrow="Finance"
        title="Your money today"
        subtitle="See what is available, what changed this month, and what needs your attention."
        actions={<><Link href="/add/catch-up" className="btn btn-ghost">Catch up</Link><Link href="/reports" className="btn btn-ghost">View reports</Link></>}
      />

      <LoggingGapBanner lastEntryDate={data.lastEntryDate} />

      <section className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4" aria-label="Financial summary">
        <MetricCard label="Available balance" value={formatMoney(data.cashBalance, currency)} detail={`As of ${new Date(data.asOfDate).toLocaleDateString()}`} />
        <MetricCard label="Left after spending" value={formatMoney(leftAfterSpending, currency)} tone={leftAfterSpending >= 0 ? "income" : "expense"} detail="Income minus expenses this month" />
        <MetricCard label="Income" value={formatMoney(data.income, currency)} tone="income" detail="Earned this month" />
        <MetricCard label="Expenses" value={formatMoney(data.expense, currency)} tone="expense" detail="Spent this month" />
      </section>

      <AddEntryButton className={buttonClass({ className: "sm:justify-self-start" })}>
        <span className="mr-2 text-xl" aria-hidden="true">+</span> Add entry
      </AddEntryButton>

      <section className="card" aria-labelledby="attention-heading">
        <div className="mb-3">
          <p className="text-xs font-bold uppercase tracking-wider text-on-surface-soft">Next steps</p>
          <h2 id="attention-heading" className="mt-1 text-lg font-semibold text-on-surface">Needs your attention</h2>
        </div>
        {(alerts.length || setupTasks.length) ? (
          <ul className="grid gap-2">
            {alerts.map((alert) => <li key={alert} className="rounded-md bg-warning-soft px-4 py-3 text-sm text-on-surface">{alert}</li>)}
            {setupTasks.map((task) => (
              <li key={`${task.href} ${task.label}`}>
                <Link
                  href={task.href}
                  className="flex items-center justify-between gap-3 rounded-md bg-primary-softer px-4 py-3 text-sm font-semibold text-primary hover:bg-primary-soft"
                >
                  <span>{task.label}</span>
                  <span aria-hidden="true">→</span>
                </Link>
              </li>
            ))}
          </ul>
        ) : (
          <EmptyState title="Nothing urgent" description="Your recorded accounts and recent activity do not need attention right now." />
        )}
      </section>

      <div className="grid gap-6 xl:grid-cols-[minmax(0,1.35fr)_minmax(320px,0.65fr)]">
        <section className="card min-w-0 self-start overflow-hidden" aria-labelledby="latest-activity-heading">
          <div className="flex min-w-0 items-end justify-between gap-4 border-b border-outline pb-4">
            <div className="min-w-0">
              <p className="text-xs font-bold uppercase tracking-wider text-on-surface-soft">Activity</p>
              <h2 id="latest-activity-heading" className="mt-1 text-lg font-semibold text-on-surface">Latest activity</h2>
              <p className="mt-1 text-xs text-on-surface-soft">Your five most recent money movements.</p>
            </div>
            <Link href="/transactions" className="shrink-0 text-sm font-semibold text-accent hover:underline">See all <span aria-hidden="true">→</span></Link>
          </div>
          {transactions.length ? <div className="min-w-0">{transactions.map((transaction) => <TransactionRow key={transaction.id} transaction={transaction} />)}</div> : <div className="pt-5"><EmptyState title="No activity yet" description="Add your first entry and it will appear here." /></div>}
        </section>

        <section>
          <div className="mb-4 flex items-end justify-between gap-4"><div><p className="text-xs font-bold uppercase tracking-wider text-on-surface-soft">Accounts</p><h2 className="mt-1 text-lg font-semibold text-on-surface">Your balances</h2></div><Link href="/settings/accounts" className="text-sm font-semibold text-accent hover:underline">Manage</Link></div>
          {visibleAccountBalances.length ? (
            <div className="grid gap-5">
              <div>
                <div className="mb-3 flex items-center justify-between gap-3">
                  <div>
                    <h3 className="text-sm font-semibold text-on-surface">Accounts</h3>
                    <p className="text-xs text-on-surface-soft">Places where your money lives.</p>
                  </div>
                  <span className="text-xs font-semibold uppercase tracking-wider text-on-surface-soft">{assetAccounts.length}</span>
                </div>
                {assetAccounts.length ? <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-1">{assetAccounts.slice(0, 4).map((account, index) => <AccountCard key={account.accountId} name={account.name} type={account.accountType} accountClass={account.accountClass} balanceMinor={account.balanceMinor} currency={account.currency} primary={index === 0} />)}</div> : <EmptyState title="No accounts" description="Create an account to begin tracking balances." />}
              </div>
              {liabilityAccounts.length ? (
                <div>
                  <div className="mb-3 flex items-center justify-between gap-3">
                  <div>
                      <h3 className="text-sm font-semibold text-on-surface">Money you owe</h3>
                      <p className="text-xs text-on-surface-soft">Debt from loans you have recorded in the app.</p>
                    </div>
                    <span className="text-xs font-semibold uppercase tracking-wider text-on-surface-soft">{liabilityAccounts.length}</span>
                  </div>
                  <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-1">
                    {liabilityAccounts.slice(0, 3).map((account, index) => (
                      <AccountCard
                        key={account.accountId}
                        name={account.name}
                        type={account.accountType}
                        accountClass={account.accountClass}
                        balanceMinor={account.balanceMinor}
                        currency={account.currency}
                        primary={index === 0}
                      />
                    ))}
                  </div>
                </div>
              ) : null}
            </div>
          ) : <EmptyState title="No accounts" description="Create an account to begin tracking balances." />}
        </section>
      </div>

      <section>
        <div className="mb-4 flex items-end justify-between gap-4"><div><p className="text-xs font-bold uppercase tracking-wider text-on-surface-soft">Goals</p><h2 className="mt-1 text-lg font-semibold text-on-surface">Savings progress</h2></div><Link href="/goals" className="text-sm font-semibold text-accent hover:underline">Manage goals</Link></div>
        {goals.length ? <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">{goals.slice(0, 3).map((goal) => <SavingsGoalCard key={goal.id} {...goal} href="/goals" />)}</div> : <EmptyState title="No savings goals yet" description="Create a personal target and track its progress here." action={<Link href="/goals" className="btn btn-ghost">Create a goal</Link>} />}
      </section>

      <div className="grid gap-6 xl:grid-cols-[minmax(0,1.35fr)_minmax(320px,0.65fr)]">
        <ChartCard title="Income and expenses" subtitle="Current month movement" summary={`Income is ${formatMoney(data.income, currency)} and expenses are ${formatMoney(data.expense, currency)}. Left after spending: ${formatMoney(leftAfterSpending, currency)}.`}>
          <CashFlowChart income={data.income} expense={data.expense} />
        </ChartCard>
        <section className="grid gap-4 sm:grid-cols-2 xl:grid-cols-1" aria-label="Financial insights">
          <MetricCard label="Net worth" value={formatMoney(data.netWorth, currency)} detail="Assets less liabilities" />
          <MetricCard label="Free cash flow" value={formatMoney(freeCashFlow, currency)} tone={freeCashFlow >= 0 ? "savings" : "expense"} />
        </section>
      </div>
    </PageShell>
  );
}

function CashFlowChart({ income, expense }: { income: number; expense: number }) {
  const max = Math.max(income, expense, 1);
  const incomeHeight = Math.max(4, Math.round((income / max) * 150));
  const expenseHeight = Math.max(4, Math.round((expense / max) * 150));
  return (
    <div className="flex h-52 items-end justify-center gap-12 border-b border-l border-outline px-8 pb-0">
      <div className="grid justify-items-center gap-2"><div className="w-16 rounded-t-md bg-income" style={{ height: incomeHeight }} /><span className="text-xs font-semibold text-on-surface-soft">Income</span></div>
      <div className="grid justify-items-center gap-2"><div className="w-16 rounded-t-md bg-expense" style={{ height: expenseHeight }} /><span className="text-xs font-semibold text-on-surface-soft">Expenses</span></div>
    </div>
  );
}
