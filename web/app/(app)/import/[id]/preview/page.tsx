"use client";

import Link from "next/link";
import { useParams, useRouter } from "next/navigation";
import { useState } from "react";
import {
  AsyncErrorState,
  Button,
  buttonClass,
  EmptyState,
  LoadingSkeleton,
  Money,
  PageHeader,
  PageShell,
} from "@/components/ui";
import { useApiCall } from "@/lib/client-api";
import { importKindLabel, importStatusLabel, importTotals, useImportData, type ImportRecord } from "@/lib/imports";

export default function PreviewPage() {
  const importId = useParams<{ id: string }>()?.id ?? "";
  const router = useRouter();
  const apiCall = useApiCall();
  const { data: imp, loading, error, notFound, retry } = useImportData<ImportRecord>(`/v1/imports/${importId}/preview`);
  const [confirming, setConfirming] = useState(false);
  const [confirmError, setConfirmError] = useState("");

  const confirm = async () => {
    setConfirming(true);
    setConfirmError("");
    try {
      await apiCall(`/v1/imports/${importId}/confirm`, { method: "POST" });
      router.push("/import");
    } catch (reason) {
      setConfirmError(reason instanceof Error ? reason.message : "Nothing was imported. Try again.");
    } finally {
      setConfirming(false);
    }
  };

  const rows = imp?.rows ?? [];
  const back = <Link href="/import" className={buttonClass({ variant: "ghost" })}>Back</Link>;

  return (
    <PageShell>
      <section className="workspaceStack">
        <PageHeader
          eyebrow="Imports"
          title={imp && imp.status !== "ready_to_confirm" ? "Workbook rows" : "Preview import"}
          subtitle="Check the totals against your workbook. It stores only monthly totals, so each entry is dated mid-month."
        />

        {loading ? (
          <LoadingSkeleton />
        ) : notFound ? (
          <EmptyState title="Import not found" description="It may belong to another sign-in." action={back} />
        ) : error || !imp ? (
          <AsyncErrorState title="We could not load this preview" description={error ?? "Nothing came back."} onRetry={retry} />
        ) : (
          <>
            <div className="card resourceBody">
              <p className="sectionKicker">{importStatusLabel(imp.status)}</p>
              <p className="font-semibold">
                {rows.length} {rows.length === 1 ? "row" : "rows"} in {imp.fileName || "this workbook"}
              </p>
              <ul className="mt-2 grid gap-1">
                {importTotals(rows).map((total) => (
                  <li key={`${total.label} ${total.currency}`} className="flex justify-between gap-4">
                    <span>
                      {total.label} ({total.count})
                    </span>
                    <Money amountMinor={total.amountMinor} currency={total.currency} />
                  </li>
                ))}
              </ul>
            </div>

            {confirmError ? (
              <p className="text-negative" role="alert">
                {confirmError}
              </p>
            ) : null}
            <div className="flex flex-wrap gap-4">
              {imp.status === "ready_to_confirm" && rows.length > 0 ? (
                <Button onClick={confirm} disabled={confirming}>
                  {confirming ? "Importing..." : rows.length === 1 ? "Import 1 row" : `Import all ${rows.length} rows`}
                </Button>
              ) : null}
              {back}
            </div>

            {rows.length > 0 ? (
              <div className="overflow-x-auto rounded-lg border border-outline bg-surface shadow-sm">
                <table className="dataTable">
                  <thead>
                    <tr className="text-on-surface-soft">
                      <th className="font-semibold">Label</th>
                      <th className="font-semibold">Type</th>
                      <th className="font-semibold">Approx. date</th>
                      <th className="numeric font-semibold">Amount</th>
                    </tr>
                  </thead>
                  <tbody>
                    {rows.map(({ id, rawData, mapped }) => (
                      <tr key={id}>
                        <td data-label="Label" className="font-semibold text-on-surface">{rawData.label ?? "-"}</td>
                        <td data-label="Type" className="text-on-surface-soft">{importKindLabel(mapped?.entryKind)}</td>
                        <td data-label="Approx. date" className="text-on-surface-soft">
                          {rawData.approximateDate ?? mapped?.transactionDate ?? "-"}
                        </td>
                        <td data-label="Amount" className="numeric text-on-surface-soft">
                          {mapped?.currency && mapped.amount !== undefined ? (
                            <Money amountMinor={mapped.amount} currency={mapped.currency} />
                          ) : (
                            "-"
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : null}
          </>
        )}
      </section>
    </PageShell>
  );
}
