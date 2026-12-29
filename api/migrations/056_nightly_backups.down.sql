drop index if exists idx_backup_jobs_one_a_night;
-- The older version needs to know who asked, and for these nobody did.
delete from backup_jobs where requested_by is null;
alter table backup_jobs drop column if exists removed_at;
alter table backup_jobs drop column if exists scheduled_for;
alter table backup_jobs alter column requested_by set not null;
