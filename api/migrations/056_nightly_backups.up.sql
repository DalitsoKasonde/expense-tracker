-- A nightly backup is asked for by nobody, and belongs to the day it is for.
alter table backup_jobs alter column requested_by drop not null;
alter table backup_jobs add column if not exists scheduled_for date;
-- When its file was deleted to make room. The row stays as history.
alter table backup_jobs add column if not exists removed_at timestamptz;
-- A failed one can be tried again; otherwise one is enough.
create unique index if not exists idx_backup_jobs_one_a_night on backup_jobs (scheduled_for) where status <> 'failed';
