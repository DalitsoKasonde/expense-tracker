-- When a task was put on a day's list. The first three are that day's main
-- ones, so the order has to be the person's and not that of the due dates.
-- Empty for those chosen before this, which go by when they were written.
alter table tasks add column if not exists chosen_at timestamptz;
