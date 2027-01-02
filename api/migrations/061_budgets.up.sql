-- How much is meant to be spent on a category each month.
create table if not exists budget_amounts (
  user_id uuid not null references users(id) on delete cascade,
  category_id uuid not null references categories(id) on delete cascade,
  currency text not null,
  -- The first day of the month this amount starts in. It stands until a later
  -- one replaces it, so a change leaves the months before it as they were.
  month date not null check (extract(day from month) = 1),
  -- Zero from the month the budget was removed.
  amount_minor bigint not null check (amount_minor >= 0),
  -- What the person cannot do without, for how much an emergency would cost.
  essential boolean not null default false,
  primary key (category_id, currency, month)
);
create index if not exists idx_budget_amounts_user on budget_amounts (user_id);
