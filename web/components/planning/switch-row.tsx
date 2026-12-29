"use client";

import { useId } from "react";

export function SwitchRow({ label, hint, checked, onChange, disabled }: { label: string; hint?: string; checked: boolean; onChange: (checked: boolean) => void; disabled?: boolean }) {
  const id = useId();
  return (
    <div className="flex items-center justify-between gap-4">
      <span className="grid">
        <span id={id} className="text-sm font-semibold text-on-surface">{label}</span>
        {hint ? <span className="text-xs text-on-surface-soft">{hint}</span> : null}
      </span>
      <button type="button" role="switch" aria-checked={checked} aria-labelledby={id} disabled={disabled} className="switch" onClick={() => onChange(!checked)} />
    </div>
  );
}
