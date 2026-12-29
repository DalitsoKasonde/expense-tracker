-- Projects, tasks and notes. Every link between them carries the owner, so the
-- database itself refuses a task in somebody else's project.
create table if not exists projects (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references users(id) on delete cascade,
  name text not null check (name ~ '\S'),
  area text not null default 'personal' check (area in ('personal', 'work')),
  description text not null default '',
  status text not null default 'active' check (status in ('active', 'on_hold', 'done', 'archived')),
  due_date date,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint projects_owner_key unique (id, user_id)
);
create index if not exists idx_projects_user on projects (user_id, status);

create table if not exists tasks (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references users(id) on delete cascade,
  project_id uuid,
  parent_id uuid,
  title text not null check (title ~ '\S'),
  details text not null default '',
  status text not null default 'todo' check (status in ('todo', 'doing', 'done')),
  due_date date,
  -- The day the person chose to work on it, which is not when it is due.
  focus_date date,
  position bigint not null default 0,
  completed_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint tasks_owner_key unique (id, user_id),
  -- Deleting a project keeps its tasks.
  constraint tasks_project_fkey foreign key (project_id, user_id) references projects (id, user_id) on delete set null (project_id),
  constraint tasks_parent_fkey foreign key (parent_id, user_id) references tasks (id, user_id) on delete cascade,
  -- A subtask is in its task's project. Stored twice, the two could disagree.
  constraint tasks_subtask_project check (parent_id is null or project_id is null),
  constraint tasks_completed check ((status = 'done') = (completed_at is not null))
);
create index if not exists idx_tasks_user_status on tasks (user_id, status, position);
create index if not exists idx_tasks_project on tasks (project_id) where project_id is not null;
create index if not exists idx_tasks_parent on tasks (parent_id) where parent_id is not null;

create table if not exists notes (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references users(id) on delete cascade,
  project_id uuid,
  title text not null default '',
  body text not null default '',
  pinned boolean not null default false,
  version integer not null default 1,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint notes_project_fkey foreign key (project_id, user_id) references projects (id, user_id) on delete set null (project_id),
  constraint notes_not_empty check (title ~ '\S' or body ~ '\S')
);
create index if not exists idx_notes_user on notes (user_id, pinned desc, updated_at desc);
create index if not exists idx_notes_project on notes (project_id) where project_id is not null;
