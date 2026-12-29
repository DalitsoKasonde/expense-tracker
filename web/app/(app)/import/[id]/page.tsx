"use client";

import Link from "next/link";
import { useParams, useRouter } from "next/navigation";
import { useState } from "react";
import {
  AsyncErrorState,
  Button,
  buttonClass,
  ConfirmationDialog,
  EmptyState,
  LoadingSkeleton,
  PageHeader,
  PageShell,
} from "@/components/ui";
import { useApiCall } from "@/lib/client-api";
import { importStatusLabel, missingRows, useImportData, type ImportRecord } from "@/lib/imports";

export default function ImportDetailPage() {
  const importId = useParams<{ id: string }>()?.id ?? "";
  const router = useRouter();
  const apiCall = useApiCall();
  const { data: imp, loading, error, notFound, retry } = useImportData<ImportRecord>(`/v1/imports/${importId}`);
  const [asking, setAsking] = useState(false);
  const [undoing, setUndoing] = useState(false);
  const [undoError, setUndoError] = useState("");

  const undo = async () => {
    setUndoing(true);
    setUndoError("");
    try {
      await apiCall(`/v1/imports/${importId}/undo`, { method: "POST" });
      router.push("/import");
    } catch (reason) {
      setUndoError(reason instanceof Error ? reason.message : "The import was not undone.");
    } finally {
      setUndoing(false);
    }
  };

  const missing = imp ? missingRows(imp) : 0;
  const back = <Link href="/import" className={buttonClass({ variant: "ghost" })}>Back</Link>;

  return (
    <PageShell>
      <section className="workspaceStack">
        <PageHeader
          eyebrow="Imports"
          title="Import details"
          subtitle="Check this import’s status, preview its transactions, or undo it."
        />

        {loading ? (
          <LoadingSkeleton />
        ) : notFound ? (
          <EmptyState title="Import not found" description="It may belong to another sign-in." action={back} />
        ) : error || !imp ? (
          <AsyncErrorState title="We could not load this import" description={error ?? "Nothing came back."} onRetry={retry} />
        ) : (
          <>
            <div className="card resourceBody">
              <p className="sectionKicker">{imp.fileName || "Workbook import"}</p>
              <h2 className="text-2xl font-bold my-2">{importStatusLabel(imp.status)}</h2>
              <p className="muted">{new Date(imp.createdAt).toLocaleString()}</p>
              {imp.error ? <p className="mt-2 text-negative">{imp.error}</p> : null}
              {missing > 0 ? (
                <p className="mt-2 text-negative">
                  {missing} of the {imp.rowCount} rows in this workbook were not recorded. Compare its rows with your
                  entries, then add what is missing yourself.
                </p>
              ) : null}
            </div>

            <div className="mt-8 flex flex-wrap gap-4">
              {imp.status === "ready_to_confirm" ? (
                <Link href={`/import/${importId}/preview`} className={buttonClass()}>
                  Preview and confirm
                </Link>
              ) : null}
              {missing > 0 ? (
                <Link href={`/import/${importId}/preview`} className={buttonClass()}>
                  See the workbook’s rows
                </Link>
              ) : null}
              {imp.status === "confirmed" ? (
                <Button variant="danger" onClick={() => setAsking(true)}>
                  Undo import
                </Button>
              ) : null}
              {back}
            </div>
          </>
        )}
      </section>

      <ConfirmationDialog
        open={asking}
        title="Undo this import?"
        description="Every entry it added is removed, including any you have changed since. Uploading the workbook again would also bring back entries you deleted."
        confirmLabel={undoing ? "Undoing..." : "Undo import"}
        destructive
        pending={undoing}
        error={undoError}
        onConfirm={undo}
        onClose={() => setAsking(false)}
      />
    </PageShell>
  );
}
