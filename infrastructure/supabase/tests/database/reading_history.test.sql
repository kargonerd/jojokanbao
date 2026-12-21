begin;
create extension if not exists pgtap with schema extensions;
select extensions.plan(18);
set local session_replication_role = replica;
insert into auth.users(id, email) values
 ('00000000-0000-4000-9000-000000008001', 'history-a@example.invalid'),
 ('00000000-0000-4000-9000-000000008002', 'history-b@example.invalid');
set local session_replication_role = origin;
select extensions.ok(not has_function_privilege('anon', 'public.sync_reading_history(uuid,jsonb,bigint)', 'execute'), 'anonymous sync is denied');
select extensions.ok(not has_table_privilege('authenticated', 'public.reader_history', 'UPDATE'), 'direct writes cannot bypass merge');
select set_config('request.jwt.claim.sub', '00000000-0000-4000-9000-000000008001', true);
select extensions.throws_ok($$select public.sync_reading_history('00000000-0000-4000-9000-000000008002', '[]')$$,
 '42501', 'Reading history account mismatch', 'a switched session cannot write the previous account payload');
select extensions.is(jsonb_array_length(public.sync_reading_history('00000000-0000-4000-9000-000000008001',
 '[{"kind":"book","datasetId":"d","itemKey":"i","title":"书","subtitle":"章","chapterId":"c","chapterProgress":0.8,"progress":80,"updatedAt":20}]')->'records'), 1, 'first device uploads a book');
select extensions.is(public.sync_reading_history('00000000-0000-4000-9000-000000008001',
 '[{"kind":"book","datasetId":"d","itemKey":"i","title":"书","subtitle":"章","progress":10,"updatedAt":10}]') #>> '{records,0,progress}', '80', 'old offline progress cannot rewind newer reading');
select extensions.is(public.sync_reading_history('00000000-0000-4000-9000-000000008001',
 '[{"kind":"book","datasetId":"d","itemKey":"i","title":"书","subtitle":"章","progress":10,"updatedAt":30}]') #>> '{records,0,progress}', '10', 'a later intentional rewind is synced');
select extensions.is(jsonb_array_length(public.sync_reading_history('00000000-0000-4000-9000-000000008001',
 '[{"kind":"periodical","publication":"rmrb","issueId":"19761009","title":"人民日报","subtitle":"","currentPage":4,"totalPages":6,"progress":0,"updatedAt":35}]')->'records'), 2, 'another device adds an issue without deleting books');
select extensions.is(public.sync_reading_history('00000000-0000-4000-9000-000000008001',
 '[{"kind":"periodical","publication":"rmrb","issueId":"20261220","title":"人民日报","subtitle":"","currentPage":2,"totalPages":8,"progress":25,"updatedAt":36}]') #>> '{records,0,issueId}', '20261220', 'reading another issue of the same periodical updates the single publication entry');
select extensions.is(jsonb_array_length(public.sync_reading_history('00000000-0000-4000-9000-000000008001',
 '[{"kind":"periodical","publication":"rmrb","issueId":"19491001","title":"人民日报","subtitle":"","currentPage":1,"totalPages":4,"progress":0,"updatedAt":32}]')->'records'), 2, 'stale offline periodical issue neither duplicates nor rewinds the publication');
select extensions.is(jsonb_array_length(public.sync_reading_history('00000000-0000-4000-9000-000000008001',
 '[{"kind":"periodical","publication":"qiushi","issueId":"2025-01","title":"求是","subtitle":"2025 年第 1 期","currentPage":1,"totalPages":0,"progress":0,"updatedAt":37}]')->'records'), 3, 'newly added periodical dataset ids and semantic issue keys sync without a new allowlist migration');
select extensions.throws_ok($$select public.sync_reading_history('00000000-0000-4000-9000-000000008001',
 '[{"kind":"periodical","publication":"INVALID_PUB","issueId":"19760910","title":"非法","subtitle":"","currentPage":1,"totalPages":4,"progress":0,"updatedAt":38}]')$$,
 '22023', 'Invalid reading record', 'malformed periodical dataset ids are rejected');
select extensions.is(jsonb_array_length(public.sync_reading_history('00000000-0000-4000-9000-000000008001', '[]', 40)->'records'), 0, 'clear removes the account history');
select extensions.is(jsonb_array_length(public.sync_reading_history('00000000-0000-4000-9000-000000008001',
 '[{"kind":"book","datasetId":"d","itemKey":"i","title":"书","subtitle":"章","progress":10,"updatedAt":30}]')->'records'), 0, 'clear tombstone prevents stale device resurrection');
select extensions.ok(
  (public.sync_reading_history('00000000-0000-4000-9000-000000008001',
   '[{"kind":"book","datasetId":"d","itemKey":"future","title":"书","subtitle":"章","progress":30,"updatedAt":8640000000000000}]')
   #>> '{records,0,updatedAt}')::numeric
    between floor(extract(epoch from clock_timestamp()) * 1000) - 60000
        and floor(extract(epoch from clock_timestamp()) * 1000),
  'a future device clock is clamped instead of rejecting the batch');
select extensions.ok(
  (public.sync_reading_history('00000000-0000-4000-9000-000000008001', '[]', 8640000000000000)->>'clearedAt')::numeric
    between floor(extract(epoch from clock_timestamp()) * 1000) - 60000
        and floor(extract(epoch from clock_timestamp()) * 1000),
  'a future clear time is clamped to server time');
select extensions.throws_ok($$select public.sync_reading_history('00000000-0000-4000-9000-000000008001', '[{"kind":"book"}]')$$,
 '22023', 'Invalid reading record', 'malformed records are rejected');
select set_config('request.jwt.claim.sub', '00000000-0000-4000-9000-000000008002', true);
set local role authenticated;
select extensions.is((select count(*)::integer from public.reader_history), 0, 'RLS hides another reader history');
reset role;
select * from extensions.finish();
rollback;
