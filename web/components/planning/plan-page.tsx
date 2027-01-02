import type { ReactNode } from "react";
import { LoadingSkeleton, PageShell } from "@/components/ui";
import { percentOf } from "@/lib/planning";

/** The frame every planning page shares: its heading, one action, then the content. */
export function PlanPage({ title, subtitle, eyebrow, action, children }: { title: string; subtitle?: string; eyebrow?: string; action?: ReactNode; children: ReactNode }) {
  return (
    <PageShell className="planPage">
      <header className="flex flex-wrap items-end justify-between gap-x-4 gap-y-3">
        <div className="min-w-0 flex-1 basis-44">
          {eyebrow ? <p className="text-xs font-semibold text-accent">{eyebrow}</p> : null}
          <h1 className="pageTitle break-words">{title}</h1>
          {subtitle ? <p className="mt-1 text-sm text-on-surface-soft">{subtitle}</p> : null}
        </div>
        {action ? <div className="flex shrink-0 flex-wrap gap-2">{action}</div> : null}
      </header>
      {children}
    </PageShell>
  );
}

export function PlanSection({ title, count, action, children, id }: { title: string; count?: number; action?: ReactNode; children: ReactNode; id?: string }) {
  return (
    <section aria-label={title} id={id} className="grid grid-cols-1 content-start gap-2">
      <div className="flex items-baseline justify-between gap-3">
        <h2 className="planHeading">
          {title}
          {count === undefined ? null : <span className="ml-2 text-xs text-on-surface-soft">{count}</span>}
        </h2>
        {action}
      </div>
      {children}
    </section>
  );
}

/** Why the last change was not saved. */
export function PlanAlert({ message }: { message: string }) {
  return message ? <p role="alert" className="rounded-md bg-negative-soft px-4 py-3 text-sm font-semibold text-negative">{message}</p> : null;
}

export function PlanSkeleton({ rows = 4 }: { rows?: number }) {
  return (
    <div className="grid gap-3">
      {Array.from({ length: rows }, (_, index) => <LoadingSkeleton key={index} className="h-20" />)}
    </div>
  );
}

export function Progress({ done, total, label, over = false }: { done: number; total: number; label: string; /** More was used than there was. */ over?: boolean }) {
  const shown = Math.min(total, Math.max(0, done));
  return (
    <div className={over ? "planProgress is-over" : "planProgress"} role="progressbar" aria-label={label} aria-valuemin={0} aria-valuemax={total} aria-valuenow={shown} aria-valuetext={total ? `${percentOf(done, total)}%` : undefined}>
      <span style={{ width: `${total ? (shown / total) * 100 : 0}%` }} />
    </div>
  );
}
