-- The Catholic readings of the day on Today. Off until someone asks for them:
-- nobody's faith, or lack of it, is assumed.
alter table user_preferences add column if not exists daily_readings boolean not null default false;
