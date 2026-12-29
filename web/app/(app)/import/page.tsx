"use client";

import Link from "next/link";
import { AsyncErrorState, buttonClass, EmptyState, LoadingSkeleton, PageHeader, PageShell } from "@/components/ui";
import { importStatusLabel, missingRows, useImportData, type ImportRecord } from "@/lib/imports";

export default function ImportPage() {
  const { data, loading, error, retry } = useImportData<ImportRecord[] | null>("/v1/imports");
  const imports = data ?? [];

  return (
    <PageShell>
      <section className="workspaceStack">
        <PageHeader
          eyebrow="Imports"
          title="Import history"
          subtitle="Review uploaded workbooks, confirm prepared transactions, or undo an import."
        />

        <Link href="/import/new" className={buttonClass({ block: true })}>
          Upload Excel
        </Link>

        {loading ? (
          <LoadingSkeleton />
        ) : error ? (
          <AsyncErrorState title="We could not load your imports" description={error} onRetry={retry} />
        ) : imports.length === 0 ? (
          <EmptyState title="No imports yet" description="Workbooks you upload are listed here." />
        ) : (
          <div className="transactionList">
            {imports.map((imp) => {
              const missing = missingRows(imp);
              return (
                <Link key={imp.id} href={`/import/${imp.id}`} className="transactionItem">
                  <div>
                    <p className="font-semibold">{imp.fileName || "Workbook import"}</p>
                    <p className="muted text-sm mt-1">
                      {importStatusLabel(imp.status)} · {new Date(imp.createdAt).toLocaleDateString()}
                    </p>
                    {imp.error ? <p className="text-sm mt-1 text-negative">{imp.error}</p> : null}
                    {missing > 0 ? (
                      <p className="text-sm mt-1 text-negative">
                        {missing} of {imp.rowCount} rows were not recorded
                      </p>
                    ) : null}
                  </div>
                </Link>
              );
            })}
          </div>
        )}
      </section>
    </PageShell>
  );
}
