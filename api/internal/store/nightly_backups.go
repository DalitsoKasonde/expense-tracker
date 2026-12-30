package store

import (
	"context"
	"errors"
	"time"

	"github.com/jackc/pgx/v5"
)

// KeptBackup is an automatic backup whose file is still on the server.
type KeptBackup struct {
	ID       string
	FileName string
	Night    time.Time
}

type SystemAdmin struct {
	ID, Email, DisplayName string
}

// ClaimNightlyBackup queues the backup for a night, and answers with nothing if
// that night has one or has failed too often. Trying for ever would keep a small
// server busy with something that is not going to work.
func (s *AdminStore) ClaimNightlyBackup(ctx context.Context, night string, attempts int) (string, error) {
	var id string
	err := s.db.QueryRow(ctx, `
		insert into backup_jobs (scheduled_for)
		select $1::date
		where not exists (select 1 from backup_jobs where scheduled_for = $1::date and status <> 'failed')
		  and (select count(*) from backup_jobs where scheduled_for = $1::date) < $2
		on conflict do nothing
		returning id::text
	`, night, attempts).Scan(&id)
	if errors.Is(err, pgx.ErrNoRows) {
		return "", nil
	}
	return id, err
}

// FailAbandonedBackups closes those a restart cut short, which would otherwise
// count as that night's for ever.
func (s *AdminStore) FailAbandonedBackups(ctx context.Context, olderThan time.Duration) error {
	_, err := s.db.Exec(ctx, `
		update backup_jobs set status = 'failed', error_message = 'the server restarted before it finished', completed_at = now()
		where status in ('queued', 'running') and coalesce(started_at, requested_at) < now() - $1::interval
	`, olderThan)
	return err
}

// NightlyBackupsKept lists them newest first.
func (s *AdminStore) NightlyBackupsKept(ctx context.Context) ([]KeptBackup, error) {
	rows, err := s.db.Query(ctx, `
		select id::text, file_name, scheduled_for from backup_jobs
		where scheduled_for is not null and status = 'completed' and removed_at is null and file_name is not null
		order by scheduled_for desc
	`)
	if err != nil {
		return nil, err
	}
	return pgx.CollectRows(rows, pgx.RowToStructByPos[KeptBackup])
}

func (s *AdminStore) MarkBackupRemoved(ctx context.Context, id string) error {
	_, err := s.db.Exec(ctx, `update backup_jobs set removed_at = now() where id = $1`, id)
	return err
}

// LastBackup is when a backup last finished or, if none ever has, when one was
// first tried. It is nil when none has been tried.
func (s *AdminStore) LastBackup(ctx context.Context) (at *time.Time, finished bool, err error) {
	err = s.db.QueryRow(ctx, `
		select coalesce(max(completed_at) filter (where status = 'completed'), min(requested_at)),
		       coalesce(bool_or(status = 'completed'), false)
		from backup_jobs
	`).Scan(&at, &finished)
	return at, finished, err
}

func (s *AdminStore) DatabaseSize(ctx context.Context) (bytes int64, err error) {
	err = s.db.QueryRow(ctx, `select pg_database_size(current_database())`).Scan(&bytes)
	return bytes, err
}

func (s *AdminStore) ActiveSystemAdmins(ctx context.Context) ([]SystemAdmin, error) {
	rows, err := s.db.Query(ctx, `select id::text, email, coalesce(display_name, '') from users where role = 'system_admin' and is_active`)
	if err != nil {
		return nil, err
	}
	return pgx.CollectRows(rows, pgx.RowToStructByPos[SystemAdmin])
}

// UncopiedBackup is a finished backup of which there is no copy elsewhere.
type UncopiedBackup struct {
	ID, FileName, Checksum string
}

// UncopiedBackups lists them newest first: if only one can be copied before
// something goes wrong, that is the one to have.
func (s *AdminStore) UncopiedBackups(ctx context.Context) ([]UncopiedBackup, error) {
	rows, err := s.db.Query(ctx, `
		select id::text, file_name, checksum_sha256 from backup_jobs
		where status = 'completed' and copied_at is null and removed_at is null
		  and file_name is not null and checksum_sha256 is not null
		order by completed_at desc
	`)
	if err != nil {
		return nil, err
	}
	return pgx.CollectRows(rows, pgx.RowToStructByPos[UncopiedBackup])
}

func (s *AdminStore) MarkBackupCopied(ctx context.Context, id string) error {
	_, err := s.db.Exec(ctx, `update backup_jobs set copied_at = now() where id = $1`, id)
	return err
}

// LastCopiedBackup is when the newest backup with a copy elsewhere was made or,
// if none has one, when the oldest was. It is nil when there are no backups.
func (s *AdminStore) LastCopiedBackup(ctx context.Context) (at *time.Time, copied bool, err error) {
	err = s.db.QueryRow(ctx, `
		select coalesce(max(completed_at) filter (where copied_at is not null), min(completed_at)),
		       coalesce(bool_or(copied_at is not null), false)
		from backup_jobs where status = 'completed'
	`).Scan(&at, &copied)
	return at, copied, err
}
