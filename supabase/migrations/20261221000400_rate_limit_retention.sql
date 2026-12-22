-- Migration: Rate limit table retention & cleanup (Issue #485)
--
-- Retention policy:
--   rate_limit_buckets         -> deleted once expired for more than 1 day
--                                 (grace period protects clock skew / in-flight windows)
--   rate_limit_sse_connections -> deleted as soon as they expire (expires_at < now())
--   rate_limit_blocked_events  -> deleted after 30 days (privacy: stores IP + user agent)
--   faucet_rate_limit          -> DROPPED: unused legacy table. POST /faucet has used
--                                 rate_limit_buckets (enforceFixedWindowRateLimit) since
--                                 the shared Supabase store was introduced; nothing in
--                                 the codebase writes to faucet_rate_limit anymore.
--
-- cleanup_rate_limit_data(...) now deletes at most one batch per table per call and
-- returns the deleted counts so the indexer job (jobs/limpiezaRateLimit.js) can loop
-- until done without holding long locks on the tables.

drop table if exists faucet_rate_limit;

-- Return type changes (void -> jsonb), so the old signature must be dropped first.
drop function if exists cleanup_rate_limit_data(interval);

create or replace function cleanup_rate_limit_data(
  p_blocked_log_retention interval default interval '30 days',
  p_bucket_grace interval default interval '1 day',
  p_batch_size integer default 1000
)
returns jsonb
language plpgsql
as $$
declare
  v_now timestamptz := now();
  v_batch integer := coalesce(nullif(p_batch_size, 0), 1000);
  v_buckets integer := 0;
  v_sse integer := 0;
  v_blocked integer := 0;
begin
  if v_batch < 1 then
    v_batch := 1000;
  end if;
  if v_batch > 10000 then
    v_batch := 10000;
  end if;

  -- Expired buckets older than the grace period (rows in active windows are kept).
  with victims as (
    select ctid
    from rate_limit_buckets
    where expires_at < v_now - p_bucket_grace
    limit v_batch
  )
  delete from rate_limit_buckets b
  using victims v
  where b.ctid = v.ctid;
  get diagnostics v_buckets = row_count;

  -- Expired SSE slots (live connections refresh expires_at via heartbeat).
  with victims as (
    select ctid
    from rate_limit_sse_connections
    where expires_at < v_now
    limit v_batch
  )
  delete from rate_limit_sse_connections c
  using victims v
  where c.ctid = v.ctid;
  get diagnostics v_sse = row_count;

  -- Blocked request log older than the retention window.
  with victims as (
    select ctid
    from rate_limit_blocked_events
    where created_at < v_now - p_blocked_log_retention
    limit v_batch
  )
  delete from rate_limit_blocked_events e
  using victims v
  where e.ctid = v.ctid;
  get diagnostics v_blocked = row_count;

  return jsonb_build_object(
    'buckets', v_buckets,
    'sse', v_sse,
    'blocked', v_blocked,
    'done', (v_buckets < v_batch and v_sse < v_batch and v_blocked < v_batch)
  );
end;
$$;
