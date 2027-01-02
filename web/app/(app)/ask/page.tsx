"use client";

import { useSearchParams } from "next/navigation";
import { Suspense, useEffect, useState } from "react";
import { PlanPage } from "@/components/planning/plan-page";
import { ProjectSelect } from "@/components/planning/project-select";
import { Chips } from "@/components/planning/segmented";
import { Button, buttonClass, Field, LoadingSkeleton, Textarea } from "@/components/ui";
import {
  ASK_APPS, ASK_BLANKS, ASK_TOPICS, askBudget, askDay, askForecast, askLink, askProject, askWeek, type AskApp, type AskTopic,
} from "@/lib/ask-ai";
import type { Budget } from "@/lib/budgets";
import { personalKey } from "@/lib/device-user";
import type { Forecast } from "@/lib/forecast";
import { planningDate, type Project, type Task, type TodayPlan, type Week } from "@/lib/planning";
import { useSpace } from "@/lib/space";
import { usePlan } from "@/lib/use-planning";

export default function AskPage() {
  return <Suspense><Ask /></Suspense>;
}

/** The question for a topic, null while what goes in it is loading. */
function useQuestion(topic: AskTopic, projectId: string) {
  const [space] = useSpace();
  const area = space === "all" ? "" : `?area=${space}`;
  const day = usePlan<TodayPlan>(topic === "day" ? `/v1/today${area}` : null);
  const week = usePlan<Week>(topic === "week" ? "/v1/week" : null);
  const budget = usePlan<Budget>(topic === "budget" ? "/v1/budgets" : null);
  const forecast = usePlan<Forecast>(topic === "forecast" ? "/v1/forecast" : null);
  const project = usePlan<Project>(topic === "project" && projectId ? `/v1/projects/${projectId}` : null);
  const tasks = usePlan<{ tasks: Task[] }>(topic === "project" && projectId ? `/v1/tasks?projectId=${projectId}&limit=500` : null);

  if (topic === "write" || topic === "explain") return { text: ASK_BLANKS[topic], error: false, retry: () => {} };
  if (topic === "project") {
    return {
      text: !projectId ? "" : project.data && tasks.data ? askProject(project.data, tasks.data.tasks, planningDate()) : null,
      error: Boolean(project.error || tasks.error), retry: () => { void project.reload(); void tasks.reload(); },
    };
  }
  const { text, from } = {
    day: { text: day.data && askDay(day.data), from: day },
    week: { text: week.data && askWeek(week.data), from: week },
    budget: { text: budget.data && askBudget(budget.data), from: budget },
    forecast: { text: forecast.data && askForecast(forecast.data), from: forecast },
  }[topic];
  return { text, error: Boolean(from.error), retry: () => void from.reload() };
}

function Ask() {
  const asked = useSearchParams();
  const [topic, setTopic] = useState<AskTopic>(() => ASK_TOPICS.find(({ value }) => value === asked?.get("topic"))?.value ?? "day");
  const [projectId, setProjectId] = useState(asked?.get("project") ?? "");
  const { text, error, retry } = useQuestion(topic, projectId);
  // What the person typed, for the question it was typed over.
  const [edited, setEdited] = useState<{ about: string; text: string } | null>(null);
  const about = `${topic} ${projectId}`;
  const mine = edited?.about === about ? edited.text : null;
  const words = mine ?? text;
  const [app, chooseApp] = useAskApp();
  const [copied, setCopied] = useState("");
  useEffect(() => setCopied(""), [about, app]);

  const { uses } = ASK_TOPICS.find(({ value }) => value === topic)!;
  const ready = Boolean(words?.trim());
  const link = askLink(app, words ?? "");

  async function copy(then: string) {
    try {
      await navigator.clipboard.writeText(words ?? "");
      setCopied(then);
    } catch {
      setCopied("It could not be copied. Select the words in the box and copy them yourself.");
    }
  }

  return (
    <PlanPage title="Ask AI" subtitle="A question written for you, to open in the AI app you use.">
      <Chips label="What to ask about" options={ASK_TOPICS} value={topic} onChange={setTopic} />
      <div className="grid max-w-3xl gap-5">
        {topic === "project" ? (
          <Field label="Project">{({ id }) => <ProjectSelect id={id} value={projectId} onChange={setProjectId} />}</Field>
        ) : null}
        {error && words === null ? (
          <p className="text-sm text-on-surface-soft">What goes in this question could not be loaded. <button type="button" className="planLink" onClick={retry}>Try again</button></p>
        ) : null}
        {words === null && !error ? <LoadingSkeleton className="h-72" /> : null}
        {words !== null && (topic !== "project" || projectId) ? (
          <>
            <Field label="Your question" hint={uses ? `It has ${uses} in it. Change or take out anything you like.` : "Add what you need to."}>
              {(props) => <Textarea {...props} rows={10} value={words} onChange={(event) => setEdited({ about, text: event.target.value })} />}
            </Field>
            {mine !== null && mine !== text ? <button type="button" className="planLink justify-self-start" onClick={() => setEdited(null)}>Start again from the original</button> : null}
            <Field label="Open it in">{() => <Chips label="Open it in" options={ASK_APPS.map(({ id, name }) => ({ value: id, label: name }))} value={app.id} onChange={chooseApp} />}</Field>
            <p className="planNotice text-sm text-on-surface">Everything in the box goes to {app.name}, under its own rules about privacy. Nothing is sent until you open it, and this app does not see the answer.</p>
            <div className="flex flex-wrap items-center gap-3">
              {ready ? (
                <a href={link.href} target="_blank" rel="noopener noreferrer" className={buttonClass()} onClick={() => { if (link.paste) void copy(`Copied. Paste it into ${app.name}.`); }}>
                  {link.paste ? `Copy and open ${app.name}` : `Open in ${app.name}`}
                </a>
              ) : <Button disabled>Open in {app.name}</Button>}
              <Button variant="ghost" disabled={!ready} onClick={() => void copy("Copied.")}>Copy</Button>
              <p role="status" className="text-sm text-on-surface-soft">{copied}</p>
            </div>
          </>
        ) : null}
      </div>
    </PlanPage>
  );
}

/** The AI app chosen last time on this device. */
function useAskApp(): [AskApp, (id: AskApp["id"]) => void] {
  const [id, setId] = useState<AskApp["id"]>(ASK_APPS[0].id);
  useEffect(() => {
    const key = personalKey("expenses.askApp");
    try {
      const kept = ASK_APPS.find((app) => app.id === (key && window.localStorage.getItem(key)));
      if (kept) setId(kept.id);
    } catch {
      // Storage is blocked; the first one will do.
    }
  }, []);
  return [ASK_APPS.find((app) => app.id === id)!, (next) => {
    setId(next);
    const key = personalKey("expenses.askApp");
    try {
      if (key) window.localStorage.setItem(key, next);
    } catch {
      // It is only remembered until the page is left.
    }
  }];
}
