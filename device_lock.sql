alter table public.lobby_players
  add column if not exists device_id text;
