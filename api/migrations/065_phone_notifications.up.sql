-- Who this server is to the phones' notification services. Made once, by the
-- server itself: every phone that turns notifications on is tied to it, so a
-- new one would silence them all.
create table if not exists push_keys (
  only_one boolean primary key default true check (only_one),
  private_key text not null,
  created_at timestamptz not null default now()
);

-- A phone or computer that is to be sent notifications.
create table if not exists push_devices (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references users(id) on delete cascade,
  -- A browser has one address. Whoever turned it on last is who it is for.
  endpoint text not null unique,
  p256dh text not null,
  auth text not null,
  name text not null,
  created_at timestamptz not null default now()
);
create index if not exists idx_push_devices_user on push_devices (user_id);

create table if not exists push_settings (
  user_id uuid primary key references users(id) on delete cascade,
  bills boolean not null default true,
  tasks boolean not null default true,
  running_short boolean not null default true,
  bonds boolean not null default true,
  -- Off, because a locked phone can be read by anyone.
  amounts boolean not null default false,
  -- The day last warned about, so that it is said once and not every morning.
  short_from date
);

-- The mornings each device has had, so that a restart does not repeat one.
create table if not exists push_sent (
  device_id uuid not null references push_devices(id) on delete cascade,
  day date not null,
  primary key (device_id, day)
);
