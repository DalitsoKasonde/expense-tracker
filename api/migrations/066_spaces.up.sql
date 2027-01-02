-- Whether a task or note is for work, for one that is in no project to say so.
-- In a project, the project's own area counts instead.
alter table tasks add column if not exists area text not null default 'personal' check (area in ('personal', 'work'));
alter table notes add column if not exists area text not null default 'personal' check (area in ('personal', 'work'));
