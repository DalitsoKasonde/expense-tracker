-- What opens first: the day, or the money overview for someone who only uses
-- the app for that.
alter table user_preferences
  add column if not exists start_screen text not null default 'today'
    constraint user_preferences_start_screen_check check (start_screen in ('today', 'finance'));
