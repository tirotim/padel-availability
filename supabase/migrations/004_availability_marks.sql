-- Shared availability ticks synced between the web page and CourtMate app.

create table if not exists availability_marks (
  mark_key text primary key,
  board_id text not null,
  person text not null,
  day_id text not null,
  start_id text not null,
  updated_at timestamptz not null default now()
);

alter table availability_marks enable row level security;
