-- Private sequence-backed pool for generated 2-3 character reader names.

drop table if exists private.profile_name_pool;
drop sequence if exists private.profile_name_seq;

create sequence private.profile_name_seq
  as integer
  minvalue 1
  no cycle;

revoke all on sequence private.profile_name_seq
  from public, anon, authenticated;

create table private.profile_name_pool (
  seq integer primary key,
  tier text not null check (tier in ('pure', 'prefixed', 'suffixed')),
  name text not null unique,
  check (pg_catalog.char_length(name) between 2 and 3),
  check (name ~ E'^[\\u3400-\\u9fff]{2,3}$')
);

revoke all on table private.profile_name_pool
  from public, anon, authenticated;

comment on table private.profile_name_pool is
  'Curated 2-3 character reader names allocated sequentially via private.profile_name_seq.';

comment on column private.profile_name_pool.seq is
  'Allocation order: pure words first, followed by shuffled 3-character pen names.';

comment on column private.profile_name_pool.tier is
  'Word source tier: pure, prefixed, or suffixed.';

comment on column private.profile_name_pool.name is
  'Simplified-Chinese reader name without any letter or numeric suffix.';
