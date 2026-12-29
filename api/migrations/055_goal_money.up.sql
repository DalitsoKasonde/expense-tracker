-- The savings goals in Money that pay for one of the person's goals. Deleting
-- the goal only lets go of them: the money is in an account of its own.
alter table savings_groups add column if not exists goal_id uuid;
alter table savings_groups drop constraint if exists savings_groups_goal_fkey;
alter table savings_groups add constraint savings_groups_goal_fkey
  foreign key (goal_id, user_id) references goals (id, user_id) on delete set null (goal_id);
create index if not exists idx_savings_groups_goal on savings_groups (goal_id) where goal_id is not null;
