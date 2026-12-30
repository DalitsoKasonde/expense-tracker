-- When a copy of a backup reached the storage kept away from this server.
alter table backup_jobs add column if not exists copied_at timestamptz;
