"use client";

import { useState, type ReactNode } from "react";
import { AddEntryDialog, type EntryKind } from "@/components/add-entry-dialog";
import { SavedToast } from "@/components/add-entry/saved-toast";
import { useSavedMessage } from "@/components/add-entry/use-saved-message";

type AddEntryButtonProps = {
  children: ReactNode;
  className: string;
  /** Opens straight onto this kind, skipping the picker; "Change" still offers the rest. */
  initialEntryKind?: EntryKind;
  /** Where a transfer goes, when the button already says so. */
  initialDestinationAccountId?: string;
  /** For a button that says less than it means, read on its own. */
  label?: string;
};

export function AddEntryButton({ children, className, initialEntryKind, initialDestinationAccountId, label }: AddEntryButtonProps) {
  const [open, setOpen] = useState(false);
  const { message, dismiss, confirm } = useSavedMessage();

  return (
    <>
      <button type="button" aria-label={label} className={className} onClick={() => setOpen(true)}>
        {children}
      </button>
      <AddEntryDialog
        open={open}
        onClose={() => setOpen(false)}
        onSaved={(entry) => void confirm(entry)}
        initialEntryKind={initialEntryKind}
        initialDestinationAccountId={initialDestinationAccountId}
      />
      <SavedToast message={message} onDismiss={dismiss} />
    </>
  );
}
