-- Remove letter suffixes from existing reader codes and allocate unique
-- 2-3 character names sequentially for new readers.

create or replace function private.random_profile_display_name()
returns text
language plpgsql
volatile
set search_path = ''
as $$
declare
  next_seq integer;
  candidate text;
begin
  loop
    next_seq := pg_catalog.nextval('private.profile_name_seq');

    select pool.name
    into candidate
    from private.profile_name_pool as pool
    where pool.seq = next_seq;

    if not found then
      raise exception 'profile name pool exhausted';
    end if;

    exit when not exists (
      select 1
      from public.profiles as profile
      where profile.display_name = candidate
    );
  end loop;

  return candidate;
end;
$$;

revoke execute on function private.random_profile_display_name()
  from public, anon, authenticated;

drop index if exists public.profiles_display_name_unique;

create index if not exists profiles_display_name_idx
  on public.profiles (display_name);

alter table public.profiles
  drop constraint if exists profiles_display_name_check;

update public.profiles
set display_name = pg_catalog.split_part(display_name, '-', 1)
where display_name like '%-%';

alter table public.profiles
  add constraint profiles_display_name_check
  check (
    pg_catalog.char_length(display_name) between 2 and 7
    and display_name ~ E'^[\\u3400-\\u9fff]{2,7}$'
  );

comment on column public.profiles.display_name is
  'Reader code allocated sequentially from a curated 2-3 character pool without suffixes; legacy stripped base names up to 7 characters remain valid.';
