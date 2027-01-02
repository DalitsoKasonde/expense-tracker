drop index if exists idx_transactions_project;
alter table transactions drop constraint if exists transactions_project_spending, drop constraint if exists transactions_project_fkey, drop column if exists project_id;
alter table projects drop constraint if exists projects_budget, drop column if exists budget_currency, drop column if exists budget_minor;
