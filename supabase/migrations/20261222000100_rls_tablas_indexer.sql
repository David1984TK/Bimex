-- Row Level Security for the tables written by the indexer.
--
-- REQUIRES the indexer to use the service_role key in SUPABASE_KEY. With the
-- anon key every indexer write fails after this migration. See
-- docs/migraciones-supabase.md before applying it in production.
--
-- The frontend ships the anon key in its bundle, so without RLS any visitor
-- could write to these tables. service_role bypasses RLS.

-- Public data: anyone can read it, only the indexer writes it.
do $$
declare
  t text;
begin
  foreach t in array array['proyectos', 'aportaciones', 'eventos', 'proyecto_evidencia'] loop
    execute format('alter table %I enable row level security', t);
    execute format('drop policy if exists "Lectura publica" on %I', t);
    execute format('create policy "Lectura publica" on %I for select to anon, authenticated using (true)', t);
    execute format('revoke insert, update, delete, truncate on %I from anon, authenticated', t);
  end loop;

  -- Internal data: no policies, so anon/authenticated cannot read or write it.
  foreach t in array array[
    'rate_limit_buckets', 'rate_limit_blocked_events', 'rate_limit_sse_connections',
    'project_events', 'reportes_mensuales', 'yield_snapshots'
  ] loop
    execute format('alter table %I enable row level security', t);
    execute format('revoke all on %I from anon, authenticated', t);
  end loop;
end
$$;

-- These were named "service role" but applied to every role.
drop policy if exists "service role full access" on project_events;
drop policy if exists "service role full access reportes" on reportes_mensuales;
drop policy if exists "service role full access snapshots" on yield_snapshots;

grant select on proyectos, aportaciones, eventos, proyecto_evidencia to anon, authenticated;
grant all on
  proyectos, aportaciones, eventos, proyecto_evidencia, audit_log, indexer_state,
  rate_limit_buckets, rate_limit_blocked_events, rate_limit_sse_connections,
  project_events, reportes_mensuales, yield_snapshots
to service_role;
grant usage, select on all sequences in schema public to service_role;

-- Postgres lets every role execute new functions by default.
do $$
declare
  f regprocedure;
begin
  for f in
    select p.oid::regprocedure
    from pg_proc p
    join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public'
      and p.proname in (
        'registrar_evento_indexado', 'incrementar_yield_entregado', 'cleanup_rate_limit_data',
        'consume_rate_limit_bucket', 'acquire_sse_connection', 'heartbeat_sse_connection',
        'release_sse_connection'
      )
  loop
    execute format('revoke execute on function %s from public, anon, authenticated', f);
    execute format('grant execute on function %s to service_role', f);
  end loop;
end
$$;
