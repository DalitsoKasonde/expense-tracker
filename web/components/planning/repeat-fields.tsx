"use client";

import { Field, Select } from "@/components/ui";
import { REMINDER_LABELS, REPEAT_LABELS, reminderText, repeatText, type Repeats } from "@/lib/repeats";

const NEEDS_DATE = "Choose a due date first.";

/** Both are counted from the due date, so without one there is nothing to choose. */
export function RepeatField({ value, from, onChange }: { value: string; /** The date it is counted from. */ from: string | null; onChange: (value: string) => void }) {
  const hint = !from ? NEEDS_DATE : value ? `${repeatText(value as Repeats, from)} The next one is added when you finish this one.` : undefined;
  return (
    <Field label="Repeats" hint={hint}>
      {(props) => (
        <Select {...props} disabled={!from} value={value} onChange={(event) => onChange(event.target.value)}>
          <option value="">No</option>
          {Object.entries(REPEAT_LABELS).map(([one, label]) => <option key={one} value={one}>{label}</option>)}
        </Select>
      )}
    </Field>
  );
}

export function ReminderField({ value, dated, onChange }: { value: string; dated: boolean; onChange: (value: string) => void }) {
  return (
    <Field label="Remind me" hint={dated ? reminderText(value) || undefined : NEEDS_DATE}>
      {(props) => (
        <Select {...props} disabled={!dated} value={value} onChange={(event) => onChange(event.target.value)}>
          {Object.entries(REMINDER_LABELS).sort(([a], [b]) => Number(a || -1) - Number(b || -1)).map(([one, label]) => <option key={one} value={one}>{label}</option>)}
        </Select>
      )}
    </Field>
  );
}
