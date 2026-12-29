-- Small things to repeat, the days they were kept, and what the person writes
-- about a week. As in 051, every link carries the owner.
create table if not exists habits (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references users(id) on delete cascade,
  name text not null check (name ~ '\S'),
  -- Nobody is behind on a habit they had not taken up yet.
  started_on date not null,
  created_at timestamptz not null default now(),
  constraint habits_owner_key unique (id, user_id)
);
create index if not exists idx_habits_user on habits (user_id, created_at);

create table if not exists habit_days (
  habit_id uuid not null,
  user_id uuid not null,
  day date not null,
  primary key (habit_id, day),
  constraint habit_days_habit_fkey foreign key (habit_id, user_id) references habits (id, user_id) on delete cascade
);
create index if not exists idx_habit_days_user on habit_days (user_id, day);

-- A day a task was planned for that went by without it being finished. Moving
-- the task on changes its focus_date, and the day it was missed would otherwise
-- look as if nothing had been planned.
create table if not exists task_slips (
  task_id uuid not null,
  user_id uuid not null,
  day date not null,
  primary key (task_id, day),
  constraint task_slips_task_fkey foreign key (task_id, user_id) references tasks (id, user_id) on delete cascade
);
create index if not exists idx_task_slips_user on task_slips (user_id, day);
create index if not exists idx_tasks_focus on tasks (user_id, focus_date) where focus_date is not null;

create table if not exists week_reviews (
  user_id uuid not null references users(id) on delete cascade,
  -- The Monday it begins on.
  week date not null check (extract(isodow from week) = 1),
  review text not null,
  updated_at timestamptz not null default now(),
  primary key (user_id, week)
);
