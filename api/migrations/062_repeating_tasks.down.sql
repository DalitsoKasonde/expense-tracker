alter table tasks
  drop constraint if exists tasks_repeats_dated,
  drop constraint if exists tasks_remind_dated,
  drop column if exists next_id,
  drop column if exists remind_days,
  drop column if exists repeats_from,
  drop column if exists repeats;
