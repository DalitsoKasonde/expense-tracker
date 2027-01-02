"use client";

import Link from "next/link";
import type { Route } from "next";
import { useSession } from "next-auth/react";
import { LoggingGapBanner } from "@/components/logging-gap-banner";
import { TodayIcon } from "@/components/nav-icons";
import { BillsSoon } from "@/components/planning/bills";
import { DailyReadings } from "@/components/planning/daily-readings";
import { DayHero } from "@/components/planning/day-hero";
import { ShortWarning } from "@/components/planning/forecast-parts";
import { GoalRow } from "@/components/planning/goal-board";
import { HabitTicks } from "@/components/planning/habits";
import { usePayBill } from "@/components/planning/pay-bill";
import { PlanAlert, PlanSection, PlanSkeleton, Progress } from "@/components/planning/plan-page";
import { SpaceChips } from "@/components/planning/segmented";
import { TaskRow, TodayToggle, type Change } from "@/components/planning/task-row";
import { TodayScore, WeekBars } from "@/components/planning/week-progress";
import { QuickAddButton } from "@/components/quick-add/quick-add";
import { AsyncErrorState, Button, buttonClass, LoadingSkeleton, Money, PageShell } from "@/components/ui";
import { useEntriesChanged } from "@/lib/entries-bus";
import { capitalised, daySummary, longDate, noteName, weekScore, whenChosen, whenSaved, type Habit, type PlannedDay, type Task, type TodayPlan } from "@/lib/planning";
import { useSpace } from "@/lib/space";
import { useUnifiedDashboard } from "@/lib/use-unified-dashboard";
import { usePlan, usePlanChange, usePlanningDay } from "@/lib/use-planning";

export default function TodayPage() {
  const { data: session } = useSession();
  const [space] = useSpace();
  const atWork = space === "work";
  const { data: plan, error, loading, reload } = usePlan<TodayPlan>(space === "all" ? "/v1/today" : `/v1/today?area=${space}`, { keepPrevious: true });
  // Money put towards a goal shows on it, and a bill that is paid goes.
  useEntriesChanged(reload);
  const { change, error: changeError } = usePlanChange();
  const day = usePlanningDay(plan?.date, reload);

  const { pay, payDialog } = usePayBill();

  const summary = plan ? daySummary(plan) : error ? "Here is what can be shown." : "Getting your day ready.";
  const empty = plan && !plan.focus.length && !plan.overdue.length && !plan.dueToday.length && !plan.earlier.length;

  return (
    <>
      <DayHero name={session?.user?.name} summary={summary} photoId={plan?.photoId} />
      <PageShell className="planPage">
        <PlanAlert message={changeError} />
        {/* A copy from another day would warn about one that may be over. */}
        {plan?.short && plan.date === day && !atWork ? <ShortWarning short={plan.short} date={day} /> : null}
        {plan?.hasWork || space !== "all" ? <SpaceChips label="Show on Today" /> : null}
        {atWork ? null : <DailyReadings />}
        <div className="todayColumns">
          <div className="grid grid-cols-1 content-start gap-7">
            {loading ? <PlanSkeleton /> : null}
            {error ? <AsyncErrorState title="We couldn't load your tasks" description="Nothing has been lost. Check your connection and try again." onRetry={() => void reload()} /> : null}
            {empty ? (
              <div className="planEmpty">
                <TodayIcon aria-hidden="true" />
                <h2 className="planHeading">What would make today a good day?</h2>
                <p>Write down one thing. You can put it in a project later, or never.</p>
                <QuickAddButton className={buttonClass()} initialTab="task" forToday>Add a task for today</QuickAddButton>
              </div>
            ) : null}
            {plan && !empty ? <DayTasks plan={plan} day={day} change={change} /> : null}
            {plan?.bills?.length && !atWork ? <BillsSoon bills={plan.bills} today={day} onPay={pay} /> : null}
          </div>
          {!atWork && (plan?.days || plan?.habits) ? (
            <div className="grid grid-cols-1 content-start gap-7">
              {plan.days ? <WeeklyProgress days={plan.days} today={day} /> : null}
              {plan.habits ? <TodayHabits habits={plan.habits} date={plan.date} today={day} change={change} /> : null}
            </div>
          ) : null}
          {plan?.goals?.length && !atWork ? (
            <div className="todayGoals">
              <PlanSection title="What I'm working towards" action={<Link href={"/vision" as Route} className="planLink">All goals</Link>}>
                <GoalRow goals={plan.goals.slice(0, 5)} />
              </PlanSection>
            </div>
          ) : null}
        </div>
        <div className="todayMore">
          {plan?.projects.length ? <ActiveProjects plan={plan} /> : null}
          {plan?.notes.length ? (
            <PlanSection title="Recent notes" action={<Link href={"/notes" as Route} className="planLink">All</Link>}>
              <ul className="grid grid-cols-1 gap-3">
                {plan.notes.slice(0, 3).map((note) => (
                  <li key={note.id}>
                    <Link href={`/notes/${note.id}` as Route} className="planTitleLink block truncate">{noteName(note)}</Link>
                    <span className="text-xs text-on-surface-soft">{whenSaved(note.updatedAt)}</span>
                  </li>
                ))}
              </ul>
            </PlanSection>
          ) : null}
          {plan && !plan.projects.length && !plan.notes.length ? (
            <p className="text-sm text-on-surface-soft">Projects and notes will appear here once you start one.</p>
          ) : null}
          {atWork ? <p className="text-sm text-on-surface-soft">Only work is shown here. Your bills, habits, goals and money are under All and Personal.</p> : <MoneyToday />}
        </div>
        {payDialog}
      </PageShell>
    </>
  );
}

function DayTasks({ plan, day, change }: { plan: TodayPlan; day: string; change: Change }) {
  const today = plan.date;
  const setDay = (task: Task, focusDate: string | null) => void change(`/v1/tasks/${task.id}`, { method: "PATCH", body: { focusDate } });
  const done = plan.focus.filter((task) => task.status === "done").length;
  const offered = [{ name: "Overdue", tasks: plan.overdue }, { name: "Due today", tasks: plan.dueToday }];

  return (
    <>
      <section className="card grid gap-1" aria-label="Chosen for today">
        <div className="flex items-baseline justify-between gap-3">
          <h2 className="planHeading">Chosen for today</h2>
          {plan.focus.length ? <span className="text-xs text-on-surface-soft">{done} of {plan.focus.length} done</span> : null}
        </div>
        {plan.focus.length ? (
          <ul className="planLines">
            {plan.focus.map((task) => (
              <TaskRow key={task.id} task={task} today={today} change={change}>
                <TodayToggle task={task} today={today} change={change} />
              </TaskRow>
            ))}
          </ul>
        ) : (
          <p className="py-2 text-sm text-on-surface-soft">Nothing yet. Choose from what is due below, or add something new.</p>
        )}
      </section>

      {offered.map(({ name, tasks }) => tasks.length ? (
        <PlanSection key={name} title={name}>
          <ul className="planLines border-t border-outline">
            {tasks.map((task) => (
              <TaskRow key={task.id} task={task} today={today} change={change}>
                <Button variant="ghost" size="sm" aria-label={`Do "${task.title}" today`} onClick={() => setDay(task, day)}>Do today</Button>
              </TaskRow>
            ))}
          </ul>
        </PlanSection>
      ) : null)}

      {plan.earlier.length ? (
        <section className="planNotice" aria-label="Left from earlier">
          <h2 className="planHeading">Left from earlier</h2>
          <ul className="grid grid-cols-1 gap-3">
            {plan.earlier.map((task) => (
              <li key={task.id} className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
                <span className="min-w-0">
                  <Link href={`/tasks/${task.id}` as Route} className="planTitleLink">{task.title}</Link>
                  <span className="block text-xs text-on-surface-soft">{whenChosen(task.focusDate, today)}</span>
                </span>
                <span className="flex gap-4">
                  <button type="button" className="planLink" aria-label={`Do "${task.title}" today`} onClick={() => setDay(task, day)}>Do today</button>
                  <button type="button" className="planLink is-quiet" aria-label={`Let "${task.title}" wait`} onClick={() => setDay(task, null)}>Let it wait</button>
                </span>
              </li>
            ))}
          </ul>
        </section>
      ) : null}

      {plan.hasMoreTasks ? <p className="text-sm text-on-surface-soft">There is more waiting than fits here. <Link href={"/tasks" as Route} className="planLink">See all tasks</Link></p> : null}
    </>
  );
}

function WeeklyProgress({ days, today }: { days: PlannedDay[]; today: string }) {
  const { percent, change } = weekScore(days);
  return (
    <PlanSection title="Weekly progress" action={<Link href={"/week" as Route} className="planLink">Plan the week</Link>}>
      {percent === null ? <p className="text-sm text-on-surface-soft">Nothing has been planned in the last seven days.</p> : (
        <>
          <p className="flex flex-wrap items-baseline gap-x-3">
            <span className="text-3xl font-semibold tabular-nums text-on-surface">{percent}%</span>
            {change ? <span className="text-xs text-on-surface-soft">{capitalised(change)}</span> : null}
          </p>
          <WeekBars days={days} today={today} />
          <TodayScore days={days} today={today} />
        </>
      )}
    </PlanSection>
  );
}

function TodayHabits({ habits, date, today, change }: { habits: Habit[]; /** The day they were asked for. */ date: string; today: string; change: Change }) {
  if (date !== today) {
    return (
      <PlanSection title="Habits" action={<Link href={"/habits" as Route} className="planLink">See your habits</Link>}>
        <p className="text-sm text-on-surface-soft">What is on this device is from {longDate(date)}. Today&apos;s habits show once you are connected.</p>
      </PlanSection>
    );
  }
  const kept = habits.filter((habit) => habit.days.at(-1)).length;
  return (
    <PlanSection title="Habits" action={<Link href={"/habits" as Route} className="planLink">{habits.length ? `${kept} of ${habits.length} today` : "Add a habit"}</Link>}>
      {habits.length ? <HabitTicks habits={habits} today={today} change={change} /> : <p className="text-sm text-on-surface-soft">Something small to do every day can be ticked off here.</p>}
    </PlanSection>
  );
}

function ActiveProjects({ plan }: { plan: TodayPlan }) {
  return (
    <PlanSection title="Active projects" action={<Link href={"/projects" as Route} className="planLink">All</Link>}>
      <ul className="grid grid-cols-1 gap-3">
        {plan.projects.slice(0, 5).map((project) => {
          const total = project.openTaskCount + project.doneTaskCount;
          return (
            <li key={project.id} className="grid grid-cols-1 gap-1">
              <span className="flex items-baseline justify-between gap-3">
                <Link href={`/projects/${project.id}` as Route} className="planTitleLink min-w-0 truncate">{project.name}</Link>
                <span className="shrink-0 text-xs text-on-surface-soft">{total ? `${project.doneTaskCount} of ${total} done` : "No tasks yet"}</span>
              </span>
              <Progress label={project.name} done={project.doneTaskCount} total={total} />
            </li>
          );
        })}
      </ul>
    </PlanSection>
  );
}

function MoneyToday() {
  const { data, loading, error, reload } = useUnifiedDashboard();
  useEntriesChanged(reload);
  const due = data?.bondPaymentsDue ?? data?.redemptionsDue?.length ?? 0;

  return (
    <PlanSection title="Money" action={<Link href="/finance" className="planLink">Open Money</Link>}>
      {data ? (
        <>
          <p className="text-xl font-semibold text-on-surface"><Money amountMinor={data.cashBalance} currency={data.currency} /></p>
          <p className="text-xs text-on-surface-soft">
            Available balance.
            {/* Absent from an answer saved before the API sent it. */}
            {data.expenseToday === undefined ? null : <> <Money amountMinor={data.expenseToday} currency={data.currency} /> spent today.</>}
          </p>
          {due ? <Link href="/investments/bonds" className="planLink">{due === 1 ? "A bond payment is due. Confirm it when it arrives" : `${due} bond payments are due. Confirm them when they arrive`}</Link> : null}
          <LoggingGapBanner lastEntryDate={data.lastEntryDate} />
        </>
      ) : null}
      {!data && loading ? <LoadingSkeleton className="h-14" /> : null}
      {!data && !loading && error ? <p className="text-sm text-on-surface-soft">Your balance could not be loaded. <button type="button" className="planLink" onClick={reload}>Try again</button></p> : null}
    </PlanSection>
  );
}
