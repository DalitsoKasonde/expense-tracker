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

const blank = { name: "", reason: "", firstStep: "" };

export function GoalDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const router = useRouter();
  const { change, error, saving, clearError } = usePlanChange();
  const photo = usePhotoChange("", null);
  const { clear: clearPhoto } = photo;
  const [form, setForm] = useState(blank);
  const [file, setFile] = useState<File | null>(null);
  const key = useRef("");

  useEffect(() => {
    if (!open) return;
    setForm(blank);
    setFile(null);
    // One for each time the form is opened: trying again must not make two.
    key.current = newIdempotencyKey();
    clearError();
    clearPhoto();
  }, [open, clearError, clearPhoto]);

  return (
    <FormDialog
      open={open}
      title="New goal"
      submitLabel="Save goal"
      pending={saving || photo.busy}
      error={error || (photo.error ? `Your goal is saved, but not its photo. ${photo.error}` : "")}
      onClose={onClose}
      onSubmit={async (event) => {
        event.preventDefault();
        const answer = await change<GoalDetail>("/v1/goals", { method: "POST", body: form, key: key.current });
        // Saving again after the photo failed finds the same goal, by its key.
        if (!answer.saved || (file && !(await photo.choose(file, `/v1/goals/${answer.result.id}/photo`)))) return;
        onClose();
        router.push(`/vision/${answer.result.id}` as Route);
      }}
    >
      <div className="grid gap-4">
        <Field label="Goal">
          {(props) => <Input {...props} required maxLength={200} placeholder="What do you want to have done?" value={form.name} onChange={(event) => setForm({ ...form, name: event.target.value })} />}
        </Field>
        <Field label="Why it matters">
          {(props) => <Textarea {...props} maxLength={2000} value={form.reason} onChange={(event) => setForm({ ...form, reason: event.target.value })} />}
        </Field>
        <Field label="First step, if you know it">
          {(props) => <Input {...props} maxLength={300} value={form.firstStep} onChange={(event) => setForm({ ...form, firstStep: event.target.value })} />}
        </Field>
        <div className="flex flex-wrap items-center gap-3">
          <ChoosePhoto className={buttonClass({ variant: "ghost", size: "sm" })} onChoose={setFile}>{file ? "Choose another photo" : "Add a photo"}</ChoosePhoto>
          <span role="status" className="min-w-0 truncate text-sm text-on-surface-soft">{file?.name ?? "Something that shows what it will be like."}</span>
        </div>
      </div>
    </FormDialog>
  );
}
