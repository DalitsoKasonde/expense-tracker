-- Money that is expected to arrive. It is only for the forecast: a balance
-- changes when the money is recorded.
create table if not exists expected_income (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references users(id) on delete cascade,
  name text not null check (name ~ '\S'),
  amount_minor bigint not null check (amount_minor > 0),
  currency text not null,
  frequency text not null check (frequency in ('once', 'weekly', 'monthly', 'quarterly', 'termly', 'yearly')),
  -- Every date is counted from this one, as it is for a bill.
  starts_on date not null,
  created_at timestamptz not null default now()
);
create index if not exists idx_expected_income_user on expected_income (user_id);

create table if not exists forecast_settings (
  user_id uuid not null references users(id) on delete cascade,
  currency text not null,
  -- Null to go by what is usually spent.
  everyday_minor bigint check (everyday_minor >= 0),
  -- Regular amounts the person said are not income to expect.
  declined_minor bigint[] not null default '{}',
  primary key (user_id, currency)
);
