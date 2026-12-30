"use client";

import { PageHeader, PageShell } from "@/components/ui";
import { useApiCall } from "@/lib/client-api";
import { useCallback, useEffect, useState } from "react";
import { type BackupJob, backupCopies, backupProblem, formatBytes } from "@/components/admin/admin-data";
import { AdminStatusPill, statusTone } from "@/components/admin/status-pill";
import { AdminDate } from "@/components/admin/admin-date";

export default function AdminBackupsPage() {
  const apiCall = useApiCall();
  const [backups, setBackups] = useState<BackupJob[]>([]);
  const [loading, setLoading] = useState(true);
  const [pending, setPending] = useState(false);
  const [message, setMessage] = useState("");

  const load = useCallback(async () => {
    setBackups((await apiCall<BackupJob[]>("/v1/admin/backups")) ?? []);
  }, [apiCall]);

  useEffect(() => {
    void load()
      .catch((error) => setMessage(error instanceof Error ? error.message : "The backups could not be loaded."))
      .finally(() => setLoading(false));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  async function requestBackup() {
    setPending(true);
    setMessage("");
    try {
      await apiCall("/v1/admin/backups", { method: "POST" });
      await load();
      setMessage("Backup requested. It runs in the background — refresh in a minute to see it finish.");
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "The backup could not be requested.");
    } finally {
      setPending(false);
    }
  }

  return (
    <PageShell>
      <div className="workspaceStack">
        <PageHeader
          eyebrow="System administration"
          title="Backups"
          subtitle="An encrypted copy of the database is made every night, after 2 in the morning. The last 7 nights, 4 weeks and 6 months are kept. Ones you make here are never deleted. This console can neither download nor read a backup."
          actions={
            <button className="btn btn-primary" type="button" disabled={pending} onClick={() => void requestBackup()}>
              Create encrypted backup
            </button>
          }
        />

        {message ? <p className="statusText" role="status">{message}</p> : null}

        <section className="card settingsListPanel overflow-hidden">
          <div className="settingsHeaderRow">
            <div>
              <strong>Backup history</strong>
              <p className="muted">{loading ? "Loading…" : backupProblem(backups) ?? "The latest backups are fine."}</p>
              {!loading && backups.length ? <p className="muted">{backupCopies(backups)}</p> : null}
            </div>
          </div>

          {!loading && backups.length === 0 ? <p className="muted p-4">No backup has been taken yet.</p> : null}

          {!loading && backups.length ? (
            <div className="overflow-x-auto">
              <table className="dataTable">
                <thead>
                  <tr>
                    <th>Requested</th>
                    <th>Made</th>
                    <th>Status</th>
                    <th>Size</th>
                    <th>Reference</th>
                  </tr>
                </thead>
                <tbody>
                  {backups.map((job) => (
                    <tr key={job.id}>
                      <td data-label="Requested"><AdminDate value={job.requestedAt} /></td>
                      <td data-label="Made">{job.scheduledFor ? "Automatically" : "By hand"}</td>
                      <td data-label="Status">
                        <AdminStatusPill tone={statusTone(job.status)}>{job.status}</AdminStatusPill>
                        {job.removedAt ? <div className="muted">Deleted since, to save space</div> : null}
                        {job.copiedAt ? <div className="muted">Copied away from the server</div> : null}
                        {job.errorMessage ? <div className="text-negative">{job.errorMessage}</div> : null}
                      </td>
                      <td data-label="Size">{formatBytes(job.sizeBytes)}</td>
                      <td data-label="Reference" className="adminReference">{job.checksumSha256?.slice(0, 16) ?? "—"}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : null}
        </section>
      </div>
    </PageShell>
  );
}
