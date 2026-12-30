-- What has to be paid again and again: rent, school fees, a subscription.
create table if not exists bills (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references users(id) on delete cascade,
  name text not null check (name ~ '\S'),
  -- Null when it is a different amount each time.
  amount_minor bigint check (amount_minor > 0),
  currency text not null,
  account_id uuid references accounts(id) on delete set null,
  category_id uuid references categories(id) on delete set null,
  frequency text not null check (frequency in ('weekly', 'monthly', 'quarterly', 'termly', 'yearly')),
  -- Every due date is counted from this one, so that a bill due on the 31st
  -- goes back to the 31st after February.
  starts_on date not null,
  created_at timestamptz not null default now(),
  constraint bills_owner_key unique (id, user_id)
);
create index if not exists idx_bills_user on bills (user_id);

-- The due dates that are dealt with. One whose entry was since deleted is not:
-- entries are only marked as deleted, so that is checked when this is read.
create table if not exists bill_payments (
  bill_id uuid not null,
  user_id uuid not null,
  due_date date not null,
  -- Null when nothing was paid because the person skipped it.
  transaction_id uuid references transactions(id) on delete cascade,
  primary key (bill_id, due_date),
  constraint bill_payments_bill_fkey foreign key (bill_id, user_id) references bills (id, user_id) on delete cascade
);
create index if not exists idx_bill_payments_user on bill_payments (user_id);
create index if not exists idx_bill_payments_transaction on bill_payments (transaction_id) where transaction_id is not null;
