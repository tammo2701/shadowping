alter table public.profiles
  add column if not exists display_name text;

with normalized as (
  select
    id,
    coalesce(nullif(btrim(username), ''), 'Spieler') as old_name,
    coalesce(nullif(left(regexp_replace(lower(btrim(username)), '[^a-z0-9_]+', '', 'g'), 13), ''), 'spieler') as base_handle
  from public.profiles
), ranked as (
  select *, row_number() over (partition by base_handle order by id) as duplicate_number
  from normalized
)
update public.profiles as p
set display_name = coalesce(nullif(btrim(p.display_name), ''), ranked.old_name),
    username = case
      when ranked.duplicate_number = 1 then ranked.base_handle
      else ranked.base_handle || '_' || left(replace(ranked.id::text, '-', ''), 6)
    end
from ranked
where p.id = ranked.id;

create unique index if not exists profiles_username_lower_unique
  on public.profiles (lower(username));
