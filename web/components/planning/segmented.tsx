"use client";

import { Field } from "@/components/ui";
import type { Area } from "@/lib/planning";
import { useSpace, type Space } from "@/lib/space";

/** One choice out of a few, all of them visible. */
export function Segmented<T extends string>({ label, options, value, onChange, className = "" }: {
  label: string;
  options: Array<{ value: T; label: string }>;
  value: T;
  onChange: (value: T) => void;
  className?: string;
}) {
  return (
    <div role="group" aria-label={label} className={`segmented ${className}`}>
      {options.map((option) => (
        <button key={option.value} type="button" aria-pressed={option.value === value} onClick={() => onChange(option.value)}>
          {option.label}
        </button>
      ))}
    </div>
  );
}

/** The same choice as separate chips, for filtering a list. */
export function Chips<T extends string>({ label, options, value, onChange }: {
  label: string;
  options: Array<{ value: T; label: string }>;
  value: T;
  onChange: (value: T) => void;
}) {
  return (
    <div role="group" aria-label={label} className="flex flex-wrap gap-2">
      {options.map((option) => (
        <button key={option.value} type="button" className={`rangeChip${option.value === value ? " active" : ""}`} aria-pressed={option.value === value} onClick={() => onChange(option.value)}>
          {option.label}
        </button>
      ))}
    </div>
  );
}

const AREAS: Array<{ value: Area; label: string }> = [{ value: "personal", label: "Personal" }, { value: "work", label: "Work" }];
const SPACES: Array<{ value: Space; label: string }> = [{ value: "all", label: "All" }, ...AREAS];

/** Everything, or only what is personal or for work. The choice holds on every page that has it. */
export function SpaceChips({ label }: { label: string }) {
  const [space, setSpace] = useSpace();
  return <Chips label={label} options={SPACES} value={space} onChange={setSpace} />;
}

/** For something in no project. In one, the project decides. */
export function AreaField({ value, onChange }: { value: Area; onChange: (area: Area) => void }) {
  return <Field label="Area">{() => <AreaChoice value={value} onChange={onChange} />}</Field>;
}

export function AreaChoice({ value, onChange }: { value: Area; onChange: (area: Area) => void }) {
  return <Segmented label="Area" className="min-w-48" options={AREAS} value={value} onChange={onChange} />;
}
