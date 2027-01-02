-- A task that comes round again, and when to send an email about one.
alter table tasks
  add column if not exists repeats text check (repeats in ('weekly', 'fortnightly', 'monthly', 'quarterly', 'half_yearly', 'yearly')),
  -- Every later date is counted from this one, so that a task due on the 31st
  -- goes back to the 31st after February.
  add column if not exists repeats_from date,
  -- How many days before it is due. Zero is the day itself.
  add column if not exists remind_days integer check (remind_days in (0, 1, 3, 7)),
  -- The one that was added when this one was finished.
  add column if not exists next_id uuid references tasks(id) on delete set null;

alter table tasks drop constraint if exists tasks_repeats_dated, drop constraint if exists tasks_remind_dated;
alter table tasks
  add constraint tasks_repeats_dated check ((repeats is null) = (repeats_from is null) and (repeats is null or (due_date is not null and parent_id is null))),
  add constraint tasks_remind_dated check (remind_days is null or due_date is not null);
create index if not exists idx_tasks_next on tasks (next_id) where next_id is not null;
create index if not exists idx_tasks_remind on tasks (due_date) where remind_days is not null and status <> 'done';
