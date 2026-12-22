-- SQL test for cleanup_rate_limit_data retention policy (#485).
-- Run with psql against a database where schema.sql / migrations are applied:
--   psql "$SUPABASE_DB_URL" -v ON_ERROR_STOP=1 -f bimex-indexer/supabase/tests/rate_limit_retention.test.sql
-- Wrapped in a transaction that is rolled back, so it leaves no rows behind.

begin;

-- Buckets: active window kept, recently expired (within grace) kept, old expired removed.
insert into rate_limit_buckets(key, window_start, count, expires_at, updated_at)
values
  ('test:active', now(), 1, now() + interval '1 hour', now()),
  ('test:recent-expired', now() - interval '2 hours', 1, now() - interval '2 hours', now()),
  ('test:old-expired', now() - interval '3 days', 1, now() - interval '3 days', now());

-- SSE connections: live slot kept, expired slot removed.
insert into rate_limit_sse_connections(connection_id, key, created_at, updated_at, expires_at)
values
  ('test-live', 'test:key', now(), now(), now() + interval '90 seconds'),
  ('test-dead', 'test:key', now() - interval '10 minutes', now() - interval '10 minutes', now() - interval '1 minute');

-- Blocked events: recent kept, older than retention removed.
insert into rate_limit_blocked_events(created_at, ip, scope, route)
values
  (now() - interval '1 day', '127.0.0.1', 'public', '/proyectos'),
  (now() - interval '31 days', '127.0.0.2', 'public', '/proyectos');

-- The tables must exist without the legacy faucet_rate_limit table.
do $$
begin
  if to_regclass('public.faucet_rate_limit') is not null then
    raise exception 'faucet_rate_limit should have been dropped by the migration';
  end if;
end $$;

select cleanup_rate_limit_data(interval '30 days', interval '1 day', 1000);

do $$
begin
  if not exists (select 1 from rate_limit_buckets where key = 'test:active') then
    raise exception 'active bucket was deleted';
  end if;
  if not exists (select 1 from rate_limit_buckets where key = 'test:recent-expired') then
    raise exception 'recently expired bucket within grace period was deleted';
  end if;
  if exists (select 1 from rate_limit_buckets where key = 'test:old-expired') then
    raise exception 'old expired bucket was not deleted';
  end if;

  if not exists (select 1 from rate_limit_sse_connections where connection_id = 'test-live') then
    raise exception 'live SSE connection was deleted';
  end if;
  if exists (select 1 from rate_limit_sse_connections where connection_id = 'test-dead') then
    raise exception 'expired SSE connection was not deleted';
  end if;

  if not exists (select 1 from rate_limit_blocked_events where ip = '127.0.0.1') then
    raise exception 'recent blocked event was deleted';
  end if;
  if exists (select 1 from rate_limit_blocked_events where ip = '127.0.0.2') then
    raise exception 'old blocked event was not deleted';
  end if;
end $$;

-- Batch size is honoured: requesting 1 row per table deletes at most one and reports done=false.
insert into rate_limit_blocked_events(created_at, ip)
values
  (now() - interval '40 days', '127.0.0.3'),
  (now() - interval '41 days', '127.0.0.4');

do $$
declare
  v_result jsonb;
begin
  v_result := cleanup_rate_limit_data(interval '30 days', interval '1 day', 1);
  if (v_result ->> 'blocked')::int <> 1 then
    raise exception 'batch size not honoured: expected 1 blocked delete, got %', v_result ->> 'blocked';
  end if;
  if (v_result ->> 'done')::boolean then
    raise exception 'done should be false while a full batch was returned';
  end if;
end $$;

rollback;
