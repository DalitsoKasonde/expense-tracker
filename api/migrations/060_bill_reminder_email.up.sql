-- A morning email when a bill is coming up or late. Off by default, like the
-- evening one: a reminder is only welcome to someone who asked for it.
alter table user_preferences add column if not exists email_bill_reminder boolean not null default false;
