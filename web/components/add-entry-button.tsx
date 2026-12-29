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
};

export function AddEntryButton({ children, className, initialEntryKind }: AddEntryButtonProps) {
  const [open, setOpen] = useState(false);
  const { message, dismiss, confirm } = useSavedMessage();

  return (
    <>
      <button type="button" className={className} onClick={() => setOpen(true)}>
        {children}
      </button>
      <AddEntryDialog
        open={open}
        onClose={() => setOpen(false)}
        onSaved={(entry) => void confirm(entry)}
        initialEntryKind={initialEntryKind}
      />
      <SavedToast message={message} onDismiss={dismiss} />
    </>
  );
}
