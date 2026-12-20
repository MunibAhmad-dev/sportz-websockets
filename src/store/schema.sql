create table if not exists matches (
  id          integer generated always as identity primary key,
  home        text not null,
  away        text not null,
  home_score  smallint not null default 0,
  away_score  smallint not null default 0,
  minute      smallint not null default 0,
  status      text not null default 'scheduled',
  seq         integer not null default 0,        -- number of the latest event
  created_at  timestamptz not null default now()
);

-- The log of a match. Numbers run 1, 2, 3 without gaps, which is what lets a client say "after 41, please".
create table if not exists events (
  match_id    integer not null references matches (id) on delete cascade,
  seq         integer not null,
  kind        text not null,
  team        text,
  minute      smallint not null,
  text        text not null,
  home_score  smallint not null,
  away_score  smallint not null,
  status      text not null,
  at          timestamptz not null,
  primary key (match_id, seq)
);

-- Chosen by the editor's side, so that sending the same goal twice counts once.
alter table events add column if not exists key text;
create unique index if not exists events_key on events (match_id, key) where key is not null;
