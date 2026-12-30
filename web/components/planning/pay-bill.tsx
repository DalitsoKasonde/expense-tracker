"use client";

import { useState } from "react";
import { AddEntryDialog } from "@/components/add-entry-dialog";
import { SavedToast } from "@/components/add-entry/saved-toast";
import { useSavedMessage } from "@/components/add-entry/use-saved-message";
import type { BillToPay } from "@/lib/bills";

/**
 * Opens the entry form on a bill. The form belongs to the page and not to the
 * bill's row, which goes as soon as the bill is paid.
 */
export function usePayBill() {
  const [bill, setBill] = useState<BillToPay | null>(null);
  const { message, dismiss, confirm } = useSavedMessage();
  return {
    pay: setBill,
    payDialog: (
      <>
        <AddEntryDialog open={bill !== null} bill={bill ?? undefined} initialEntryKind="expense_living" onClose={() => setBill(null)} onSaved={(entry) => void confirm(entry)} />
        <SavedToast message={message} onDismiss={dismiss} />
      </>
    ),
  };
}
