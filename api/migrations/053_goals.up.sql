-- What the person is working towards, its steps, and their own photos. As in
-- 051, every link carries the owner.
create table if not exists goals (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references users(id) on delete cascade,
  name text not null check (name ~ '\S'),
  reason text not null default '',
  reached_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint goals_owner_key unique (id, user_id)
);
create index if not exists idx_goals_user on goals (user_id, created_at);

create table if not exists goal_steps (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null,
  goal_id uuid not null,
  title text not null check (title ~ '\S'),
  done_at timestamptz,
  -- The order they were added in, which two in one instant would not have.
  position bigint generated always as identity,
  constraint goal_steps_goal_fkey foreign key (goal_id, user_id) references goals (id, user_id) on delete cascade
);
create index if not exists idx_goal_steps_goal on goal_steps (goal_id, position);

-- Kept in the database so the encrypted backup holds them too. Each belongs to
-- a goal and goes with it; without one it is the photo at the top of Today.
create table if not exists photos (
  -- New whenever the picture changes, so a copy filed under it is never stale.
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references users(id) on delete cascade,
  goal_id uuid,
  data bytea not null check (octet_length(data) <= 1048576),
  created_at timestamptz not null default now(),
  constraint photos_goal_fkey foreign key (goal_id, user_id) references goals (id, user_id) on delete cascade
);
create unique index if not exists photos_one_for_goal on photos (goal_id) where goal_id is not null;
create unique index if not exists photos_one_for_today on photos (user_id) where goal_id is null;
-- A JPEG is compressed already.
alter table photos alter column data set storage external;
