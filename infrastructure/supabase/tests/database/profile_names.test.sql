begin;

create extension if not exists pgtap with schema extensions;

select extensions.plan(18);

select extensions.col_not_null(
  'public',
  'profiles',
  'display_name',
  'every profile has a display name'
);

select extensions.ok(
  (select pg_catalog.count(*) >= 45000 from private.profile_name_pool),
  'the private pool contains at least 45,000 curated names'
);

select extensions.ok(
  (
    select
      min(case when tier = 'pure' then seq end) = 1
      and max(case when tier = 'pure' then seq end)
        < min(case when tier <> 'pure' then seq end)
    from private.profile_name_pool
  ),
  'pure words are ordered before combined 3-character names'
);

select extensions.ok(
  exists (
    select 1
    from private.profile_name_pool
    where tier = 'pure' and name = '东北虎'
  ) and exists (
    select 1
    from private.profile_name_pool
    where tier = 'pure' and name = '青瓷'
  ),
  'the pool includes familiar animal, plant, and cultural pure names'
);

select extensions.ok(
  not exists (
    select 1
    from private.profile_name_pool
    where name !~ E'^[\\u3400-\\u9fff]{2,3}$'
  ),
  'every pooled candidate is 2 to 3 Chinese characters'
);

select extensions.ok(
  not pg_catalog.has_table_privilege(
    'authenticated',
    'private.profile_name_pool',
    'select'
  ),
  'browser users cannot read the private source pool'
);

select extensions.ok(
  not pg_catalog.has_sequence_privilege(
    'authenticated',
    'private.profile_name_seq',
    'usage'
  ),
  'browser users cannot advance the private sequence'
);

create temporary table profile_name_test_state (
  generated_user_id uuid not null default extensions.gen_random_uuid(),
  named_user_id uuid not null default extensions.gen_random_uuid(),
  taken_user_1 uuid not null default extensions.gen_random_uuid(),
  taken_user_2 uuid not null default extensions.gen_random_uuid(),
  next_user_id uuid not null default extensions.gen_random_uuid(),
  next_expected_name text
);
insert into profile_name_test_state default values;

set local session_replication_role = replica;
insert into auth.users (id, email, raw_user_meta_data)
select generated_user_id, 'generated-name@example.invalid', '{}'::jsonb
from profile_name_test_state
union all
select named_user_id, 'named-reader@example.invalid', '{}'::jsonb
from profile_name_test_state
union all
select taken_user_1, 'legacy-dup-1@example.invalid', '{}'::jsonb
from profile_name_test_state
union all
select taken_user_2, 'legacy-dup-2@example.invalid', '{}'::jsonb
from profile_name_test_state
union all
select next_user_id, 'next-reader@example.invalid', '{}'::jsonb
from profile_name_test_state;
set local session_replication_role = origin;

insert into public.profiles (id)
select generated_user_id from profile_name_test_state;

insert into public.profiles (id, display_name)
select named_user_id, '不应保留的昵称' from profile_name_test_state;

select extensions.ok(
  (
    select
      profile.display_name ~ E'^[\\u3400-\\u9fff]{2,3}$'
      and exists (
        select 1
        from private.profile_name_pool as pool
        where pool.name = profile.display_name
          and pool.tier = 'pure'
      )
    from public.profiles as profile
    where profile.id = (
      select generated_user_id
      from profile_name_test_state
    )
  ),
  'a missing nickname is generated from the pure pool without suffixes'
);

select extensions.ok(
  (
    select
      profile.display_name <> '不应保留的昵称'
      and profile.display_name ~ E'^[\\u3400-\\u9fff]{2,3}$'
      and exists (
        select 1
        from private.profile_name_pool as pool
        where pool.name = profile.display_name
      )
    from public.profiles as profile
    where profile.id = (
      select named_user_id
      from profile_name_test_state
    )
  ),
  'the database ignores a client-supplied nickname'
);

-- Simulate historical duplicates (same 4+ char legacy name held by two rows)
-- and pre-occupy the next sequential pool entry so the trigger must skip it.
update profile_name_test_state
set next_expected_name = (
  select pool.name
  from private.profile_name_pool as pool
  where pool.seq = (
    select last_value + 1
    from private.profile_name_seq
  )
);

set local session_replication_role = replica;
insert into public.profiles (id, display_name)
select taken_user_1, '阳明山温泉红藻' from profile_name_test_state
union all
select taken_user_2, next_expected_name from profile_name_test_state;
set local session_replication_role = origin;

-- Also verify historical duplicates on the same base name are allowed.
update public.profiles
set display_name = '阳明山温泉红藻'
where id = (select named_user_id from profile_name_test_state);

select extensions.ok(
  (
    select pg_catalog.count(*) = 2
    from public.profiles
    where display_name = '阳明山温泉红藻'
  ),
  'legacy stripped base names up to 7 chars and historical duplicates are permitted'
);

insert into public.profiles (id)
select next_user_id from profile_name_test_state;

select extensions.ok(
  (
    select
      profile.display_name <> state.next_expected_name
      and profile.display_name ~ E'^[\\u3400-\\u9fff]{2,3}$'
    from public.profiles as profile
    cross join profile_name_test_state as state
    where profile.id = state.next_user_id
  ),
  'new nicknames skip already-occupied names instead of colliding'
);

select extensions.ok(
  not pg_catalog.has_column_privilege(
    'authenticated',
    'public.profiles',
    'display_name',
    'update'
  ),
  'browser users cannot update generated nicknames'
);

select extensions.ok(
  pg_catalog.has_column_privilege(
    'authenticated',
    'public.profiles',
    'avatar_path',
    'update'
  ),
  'browser users retain the future avatar update permission'
);

select extensions.throws_ok(
  format(
    'update public.profiles set display_name = %L where id = %L',
    '雪豹-TGH',
    (select generated_user_id from profile_name_test_state)
  ),
  '23514',
  null,
  'nicknames with letter suffixes are rejected'
);

select extensions.throws_ok(
  format(
    'update public.profiles set display_name = %L where id = %L',
    '雪',
    (select generated_user_id from profile_name_test_state)
  ),
  '23514',
  null,
  'single-character nicknames are rejected'
);

select extensions.ok(
  not pg_catalog.has_function_privilege(
    'authenticated',
    'private.random_profile_display_name()',
    'execute'
  ),
  'browser users cannot call the private generator directly'
);

select extensions.ok(
  not pg_catalog.has_function_privilege(
    'authenticated',
    'public.ensure_profile_display_name()',
    'execute'
  ),
  'browser users cannot call the trigger function directly'
);

select extensions.ok(
  exists (
    select 1
    from pg_catalog.pg_index as index_definition
    where index_definition.indrelid = 'public.profiles'::regclass
      and not index_definition.indisunique
      and index_definition.indexrelid =
        'public.profiles_display_name_idx'::regclass
  ) and pg_catalog.to_regclass('public.profiles_display_name_unique') is null,
  'the database replaces the unique index with a non-unique lookup index'
);

select * from extensions.finish();

rollback;
