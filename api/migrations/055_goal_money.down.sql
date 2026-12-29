drop index if exists idx_savings_groups_goal;
alter table savings_groups drop constraint if exists savings_groups_goal_fkey;
alter table savings_groups drop column if exists goal_id;
