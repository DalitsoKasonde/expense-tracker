"use client";

import { useEffect, useRef, useState } from "react";
import { Segmented } from "@/components/planning/segmented";
import { SwitchRow } from "@/components/planning/switch-row";
import { Field, FormDialog, Input, Textarea } from "@/components/ui";
import { newIdempotencyKey } from "@/lib/idempotency";
import { byTopic, READING_LABELS, typedLink, type NewsPage, type ReadingItem, type ReadingStatus } from "@/lib/news";
import { usePlanChange } from "@/lib/use-planning";

/** Each is made anew when it opens, so it begins from what is true then. */
export function SourcesDialog({ page, onClose, onSaved }: { page: NewsPage; onClose: () => void; onSaved: (page: NewsPage) => void }) {
  const { change, error, saving } = usePlanChange();
  const [chosen, setChosen] = useState(page.chosen);
  return (
    <FormDialog open title="News sources" description="Only headlines are shown here. A story opens on the site that wrote it." submitLabel="Save sources" pending={saving} error={error} onClose={onClose}
      onSubmit={async (event) => {
        event.preventDefault();
        const answer = await change<NewsPage>("/v1/news/sources", { method: "POST", body: { sources: chosen } });
        if (!answer.saved) return;
        onSaved(answer.result);
        onClose();
      }}>
      <div className="grid gap-6">
        {byTopic(page.sources).map(({ topic, sources }) => (
          <section key={topic} aria-label={topic} className="grid gap-3">
            <h3 className="planHeading">{topic}</h3>
            {sources.map(({ id, name }) => (
              <SwitchRow key={id} label={name} checked={chosen.includes(id)} onChange={(on) => setChosen((now) => (on ? [...now, id] : now.filter((other) => other !== id)))} />
            ))}
          </section>
        ))}
      </div>
    </FormDialog>
  );
}

export function ReadingDialog({ item, onClose, onRemove }: { /** Left out for a new one. */ item?: ReadingItem; onClose: () => void; onRemove?: () => void }) {
  const { change, error, saving } = usePlanChange();
  const [form, setForm] = useState({ title: item?.title ?? "", url: item?.url ?? "", status: item?.status ?? ("to_read" as ReadingStatus), note: item?.note ?? "" });
  const key = useRef(newIdempotencyKey());
  const showing = useRef(true);
  useEffect(() => {
    showing.current = true;
    return () => { showing.current = false; };
  }, []);

  return (
    <FormDialog open title={item ? "Change" : "Add something to read"} submitLabel="Save" pending={saving} error={error} onClose={onClose}
      secondaryAction={onRemove ? <button type="button" className="planLink is-danger" onClick={onRemove}>Remove</button> : undefined}
      onSubmit={async (event) => {
        event.preventDefault();
        const body = { ...form, url: typedLink(form.url) };
        const answer = await (item ? change(`/v1/reading/${item.id}`, { method: "PATCH", body }) : change("/v1/reading", { method: "POST", key: key.current, body }));
        // Refused, the key may belong to one whose answer was lost.
        if (answer.saved || answer.refused) key.current = newIdempotencyKey();
        if (answer.saved && showing.current) onClose();
      }}>
      <div className="grid gap-4">
        <Field label="Title">{(props) => <Input {...props} required maxLength={300} placeholder="A book, an article, a course" value={form.title} onChange={(event) => setForm({ ...form, title: event.target.value })} />}</Field>
        <Field label="Link" hint="Optional.">{(props) => <Input {...props} inputMode="url" maxLength={2000} value={form.url} onChange={(event) => setForm({ ...form, url: event.target.value })} />}</Field>
        <Field label="Where you are">
          {() => <Segmented label="Where you are" options={(Object.keys(READING_LABELS) as ReadingStatus[]).map((value) => ({ value, label: READING_LABELS[value] }))} value={form.status} onChange={(status) => setForm({ ...form, status })} />}
        </Field>
        <Field label="What I learned">{(props) => <Textarea {...props} rows={4} maxLength={5000} value={form.note} onChange={(event) => setForm({ ...form, note: event.target.value })} />}</Field>
      </div>
    </FormDialog>
  );
}
