-- What a project may cost in all, and which spending was for it.
alter table projects
  add column if not exists budget_minor bigint,
  add column if not exists budget_currency text,
  add constraint projects_budget check (
    (budget_minor is null and budget_currency is null) or (budget_minor > 0 and budget_currency is not null)
  );

alter table transactions
  add column if not exists project_id uuid,
  -- Deleting a project keeps its spending.
  add constraint transactions_project_fkey foreign key (project_id, user_id) references projects (id, user_id) on delete set null (project_id),
  -- Money moved or earned is not spent on anything.
  add constraint transactions_project_spending check (project_id is null or entry_kind = 'expense_living');
create index if not exists idx_transactions_project on transactions (project_id) where project_id is not null;
