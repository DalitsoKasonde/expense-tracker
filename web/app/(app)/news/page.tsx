"use client";

import { useRef, useState } from "react";
import { AddIcon, NewsIcon } from "@/components/nav-icons";
import { ReadingDialog, SourcesDialog } from "@/components/planning/news-dialogs";
import { PlanAlert, PlanPage, PlanSection, PlanSkeleton } from "@/components/planning/plan-page";
import { Chips } from "@/components/planning/segmented";
import { CheckCircle, type Change } from "@/components/planning/task-row";
import { AsyncErrorState, Button, ConfirmationDialog } from "@/components/ui";
import { newIdempotencyKey } from "@/lib/idempotency";
import { named, READING_LABELS, siteOf, type Headline, type NewsPage, type ReadingItem, type ReadingStatus } from "@/lib/news";
import { whenSaved } from "@/lib/planning";
import { usePlan, usePlanChange } from "@/lib/use-planning";

type View = "news" | "reading";
const STEP = 20;

export default function NewsAndReadingPage() {
  const news = usePlan<NewsPage>("/v1/news");
  const reading = usePlan<{ items: ReadingItem[] }>("/v1/reading");
  const { change, error: changeError } = usePlanChange();
  const removal = usePlanChange();
  const [view, setView] = useState<View>("news");
  const [dialog, setDialog] = useState<"sources" | "new" | { edit: ReadingItem } | { remove: ReadingItem } | null>(null);
  const close = () => setDialog(null);

  const items = reading.data?.items ?? [];
  const waiting = items.filter(({ status }) => status !== "done").length;

  return (
    <PlanPage title="News and reading" subtitle="Headlines you chose, and what you want to learn from."
      action={view === "news"
        ? news.data?.chosen.length ? <Button variant="ghost" onClick={() => setDialog("sources")}>Choose sources</Button> : null
        : <Button variant="ghost" onClick={() => setDialog("new")}><AddIcon className="size-4" aria-hidden="true" />Add</Button>}>
      <Chips<View> label="Show" options={[{ value: "news", label: "Headlines" }, { value: "reading", label: waiting ? `Reading list ${waiting}` : "Reading list" }]} value={view} onChange={setView} />
      <PlanAlert message={changeError} />
      {view === "news" ? (
        <>
          {news.loading ? <PlanSkeleton /> : null}
          {news.error ? <AsyncErrorState title="We couldn't load the news" description="Check your connection and try again." onRetry={() => void news.reload()} /> : null}
          {news.data ? <Headlines page={news.data} items={items} change={change} onChoose={() => setDialog("sources")} /> : null}
        </>
      ) : (
        <>
          {reading.loading ? <PlanSkeleton /> : null}
          {reading.error ? <AsyncErrorState title="We couldn't load your reading list" description="It is safe. Check your connection and try again." onRetry={() => void reading.reload()} /> : null}
          {reading.data && !items.length ? (
            <div className="planEmpty">
              <NewsIcon aria-hidden="true" />
              <h2 className="planHeading">Nothing to read yet</h2>
              <p>Keep a book, an article or a course here, and write down what you learned from it.</p>
              <Button onClick={() => setDialog("new")}>Add something</Button>
            </div>
          ) : null}
          <div className="grid max-w-4xl gap-6">
            {(["reading", "to_read", "done"] as ReadingStatus[]).map((status) => {
              const group = items.filter((item) => item.status === status);
              return group.length ? (
                <PlanSection key={status} title={READING_LABELS[status]} count={group.length}>
                  <ul className="card planCardList">{group.map((item) => <ReadingRow key={item.id} item={item} change={change} onEdit={() => setDialog({ edit: item })} />)}</ul>
                </PlanSection>
              ) : null;
            })}
          </div>
        </>
      )}

      {dialog === "sources" && news.data ? <SourcesDialog page={news.data} onClose={close} onSaved={news.replace} /> : null}
      {dialog === "new" ? <ReadingDialog onClose={close} /> : null}
      {dialog && typeof dialog === "object" && "edit" in dialog ? <ReadingDialog item={dialog.edit} onClose={close} onRemove={() => setDialog({ remove: dialog.edit })} /> : null}
      <ConfirmationDialog
        open={Boolean(dialog && typeof dialog === "object" && "remove" in dialog)}
        title="Remove this from your list?"
        description="What you wrote about it goes too. This cannot be undone."
        confirmLabel="Remove"
        destructive
        pending={removal.saving}
        error={removal.error}
        onClose={close}
        onConfirm={async () => {
          if (!dialog || typeof dialog !== "object" || !("remove" in dialog)) return;
          if ((await removal.change(`/v1/reading/${dialog.remove.id}`, { method: "DELETE" })).saved) close();
        }}
      />
    </PlanPage>
  );
}

function Headlines({ page, items, change, onChoose }: { page: NewsPage; items: ReadingItem[]; change: Change; onChoose: () => void }) {
  const [limit, setLimit] = useState(STEP);
  const names = new Map(page.sources.map(({ id, name }) => [id, name]));
  const saved = new Set(items.map(({ url }) => url));

  if (!page.chosen.length) {
    return (
      <div className="planEmpty">
        <NewsIcon aria-hidden="true" />
        <h2 className="planHeading">What would you like to follow?</h2>
        <p>Pick a few sources, from Zambian papers to science. You see only those, newest first.</p>
        <Button onClick={onChoose}>Choose sources</Button>
      </div>
    );
  }
  return (
    <div className="grid max-w-4xl gap-4">
      {page.failed.length ? <p className="text-sm text-on-surface-soft">{named(page.failed)} could not be reached just now.</p> : null}
      {page.headlines.length ? (
        <ul className="card planCardList" aria-label="Headlines">
          {page.headlines.slice(0, limit).map((headline) => <HeadlineRow key={headline.url} headline={headline} source={names.get(headline.source) ?? ""} saved={saved.has(headline.url)} change={change} />)}
        </ul>
      ) : null}
      {page.headlines.length > limit ? <Button variant="ghost" className="justify-self-start" onClick={() => setLimit(limit + STEP)}>Show more</Button> : null}
    </div>
  );
}

function HeadlineRow({ headline, source, saved, change }: { headline: Headline; source: string; saved: boolean; change: Change }) {
  const [saving, setSaving] = useState(false);
  const key = useRef(newIdempotencyKey());
  return (
    <li className="taskRow">
      <a href={headline.url} target="_blank" rel="noopener noreferrer" className="taskRowTitle min-w-0 flex-1">
        <span>{headline.title}</span>
        <span className="block text-xs text-on-surface-soft">{[source, headline.publishedAt ? whenSaved(headline.publishedAt) : ""].filter(Boolean).join(", ")}</span>
      </a>
      {saved ? <span className="shrink-0 text-xs text-on-surface-soft">Saved</span> : (
        <button type="button" className="planLink shrink-0" aria-label={`Read "${headline.title}" later`} disabled={saving}
          onClick={async () => {
            setSaving(true);
            const answer = await change("/v1/reading", { method: "POST", key: key.current, body: { title: headline.title, url: headline.url } });
            if (answer.saved || answer.refused) key.current = newIdempotencyKey();
            setSaving(false);
          }}>Read later</button>
      )}
    </li>
  );
}

function ReadingRow({ item, change, onEdit }: { item: ReadingItem; change: Change; onEdit: () => void }) {
  const set = async (status: ReadingStatus) => (await change(`/v1/reading/${item.id}`, { method: "PATCH", body: { status } })).saved;
  const facts = [siteOf(item.url), item.finishedAt ? `Finished ${whenSaved(item.finishedAt).replace(/^(Today|Yesterday)/, (day) => day.toLowerCase())}` : ""].filter(Boolean).join(", ");
  const words = (
    <>
      <span>{item.title}</span>
      {facts ? <span className="block text-xs text-on-surface-soft">{facts}</span> : null}
      {item.note ? <span className="mt-1 block whitespace-pre-wrap break-words text-sm text-on-surface-soft">{item.note}</span> : null}
    </>
  );
  return (
    <li className="taskRow">
      <CheckCircle label={`Finished "${item.title}"`} done={item.status === "done"} stamp={item.updatedAt} onChange={(done) => set(done ? "done" : "to_read")} />
      {item.url
        ? <a href={item.url} target="_blank" rel="noopener noreferrer" className="taskRowTitle min-w-0 flex-1">{words}</a>
        : <button type="button" className="taskRowTitle min-w-0 flex-1 text-left" onClick={onEdit}>{words}</button>}
      <span className="flex shrink-0 flex-wrap justify-end gap-x-4 gap-y-2">
        {item.status === "to_read" ? <button type="button" className="planLink" aria-label={`Start "${item.title}"`} onClick={() => void set("reading")}>Start</button> : null}
        <button type="button" className="planLink" aria-label={`Change "${item.title}"`} onClick={onEdit}>{item.status === "done" && !item.note ? "Add a note" : "Change"}</button>
      </span>
    </li>
  );
}
