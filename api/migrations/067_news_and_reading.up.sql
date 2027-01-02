-- The news sources each person asked for. None at first. They are names from a
-- list in the code, never addresses somebody typed: the server fetches them.
create table if not exists news_choices (
  user_id uuid not null references users(id) on delete cascade,
  source text not null check (source ~ '^[a-z-]{1,40}$'),
  primary key (user_id, source)
);

-- Things to read and learn from: an article, a book, a course.
create table if not exists reading_items (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references users(id) on delete cascade,
  title text not null check (title <> ''),
  url text not null default '',
  status text not null default 'to_read' check (status in ('to_read', 'reading', 'done')),
  -- What was learned from it.
  note text not null default '',
  finished_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check ((status = 'done') = (finished_at is not null))
);
create index if not exists reading_items_user_idx on reading_items (user_id, status, created_at desc);
-- Saving the same headline twice keeps one.
create unique index if not exists reading_items_url_idx on reading_items (user_id, md5(url)) where url <> '';
