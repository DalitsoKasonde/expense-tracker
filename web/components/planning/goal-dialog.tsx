"use client";

import type { Route } from "next";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { ChoosePhoto } from "@/components/planning/photo";
import { buttonClass, Field, FormDialog, Input, Textarea } from "@/components/ui";
import { newIdempotencyKey } from "@/lib/idempotency";
import type { GoalDetail } from "@/lib/planning";
import { usePhotoChange } from "@/lib/use-photo";
import { usePlanChange } from "@/lib/use-planning";

type Props = { open: boolean; onClose: () => void };

/** Each opening is a form of its own, so a slow save from the last one cannot reach into it. */
export function GoalDialog({ open, onClose }: Props) {
  const [opening, setOpening] = useState(0);
  useEffect(() => (open ? () => setOpening((now) => now + 1) : undefined), [open]);
  return <GoalForm key={opening} open={open} onClose={onClose} />;
}

function GoalForm({ open, onClose }: Props) {
  const router = useRouter();
  const { change, error, saving } = usePlanChange();
  const photo = usePhotoChange("", null);
  const [form, setForm] = useState({ name: "", reason: "", firstStep: "" });
  const [file, setFile] = useState<File | null>(null);
  // The goal, once it is saved and only its photo is not.
  const [made, setMade] = useState("");
  // Trying again must not make two.
  const key = useRef(newIdempotencyKey());
  // Cancelled, or on another page: what was sent still finishes, out of sight.
  const gone = useRef(false);
  useEffect(() => {
    gone.current = false;
    return () => { gone.current = true; };
  }, []);

  return (
    <FormDialog
      open={open}
      title="New goal"
      submitLabel={made ? "Try the photo again" : "Save goal"}
      pending={saving || photo.busy}
      error={error || (photo.error ? `Your goal is saved, but not its photo. ${photo.error}` : "")}
      onClose={onClose}
      onSubmit={async (event) => {
        event.preventDefault();
        let id = made;
        if (!id) {
          const answer = await change<GoalDetail>("/v1/goals", { method: "POST", body: form, key: key.current });
          if (!answer.saved) return;
          id = answer.result.id;
          setMade(id);
        }
        if (file && !(await photo.choose(file, `/v1/goals/${id}/photo`))) return;
        if (gone.current) return;
        onClose();
        router.push(`/vision/${id}` as Route);
      }}
    >
      <div className="grid gap-4">
        <Field label="Goal">
          {(props) => <Input {...props} required disabled={!!made} maxLength={200} placeholder="What do you want to have done?" value={form.name} onChange={(event) => setForm({ ...form, name: event.target.value })} />}
        </Field>
        <Field label="Why it matters">
          {(props) => <Textarea {...props} disabled={!!made} maxLength={2000} value={form.reason} onChange={(event) => setForm({ ...form, reason: event.target.value })} />}
        </Field>
        <Field label="First step, if you know it">
          {(props) => <Input {...props} disabled={!!made} maxLength={300} value={form.firstStep} onChange={(event) => setForm({ ...form, firstStep: event.target.value })} />}
        </Field>
        <div className="flex flex-wrap items-center gap-3">
          <ChoosePhoto className={buttonClass({ variant: "ghost", size: "sm" })} onChoose={setFile}>{file ? "Choose another photo" : "Add a photo"}</ChoosePhoto>
          <span role="status" className="min-w-0 truncate text-sm text-on-surface-soft">{file?.name ?? "Something that shows what it will be like."}</span>
        </div>
      </div>
    </FormDialog>
  );
}
