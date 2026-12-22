-- Baseline: consolidated schema of the Bimex Supabase project before #480.
-- Built from the historical files:
--   bimex-indexer/schema.sql
--   bimex-indexer/supabase/migration_notifications.sql
--   bimex-indexer/supabase/migration_reporte_mensual.sql
-- This is the single source of truth for the database schema.
-- Every later change to the schema must be a new migration in this folder.

-- Supabase creates this publication by default; create it for plain Postgres
-- (CI / local verification) when it is missing.
do $$
begin
  if not exists (select 1 from pg_publication where pubname = 'supabase_realtime') then
    create publication supabase_realtime;
  end if;
end
$$;

-- ─── Core tables ─────────────────────────────────────────────────────────────

create table if not exists proyectos (
  id              integer primary key,
  dueno           text,
  nombre          text,
  meta            numeric,
  total_aportado  numeric default 0,
  yield_entregado numeric default 0,
  estado          text,
  motivo_rechazo  text,
  created_at      timestamptz
);

create table if not exists aportaciones (
  proyecto_id  integer references proyectos(id),
  contribuidor text,
  monto        numeric,
  retirado     boolean default false,
  timestamp    timestamptz,
  primary key (proyecto_id, contribuidor)
);

create table if not exists eventos (
  id          bigserial primary key,
  tipo        text not null,
  contract_id text not null,
  fn_name     text,
  data        jsonb,
  ledger      bigint,
  tx_hash     text unique,
  timestamp   timestamptz
);

-- Indexes for fast lookups (duplicates are removed in later migrations).
create index if not exists eventos_tipo_idx         on eventos(tipo);
create index if not exists eventos_ledger_idx       on eventos(ledger desc);
create index if not exists aportaciones_proj_idx    on aportaciones(proyecto_id);
create index if not exists aportaciones_backer_idx  on aportaciones(contribuidor);

-- Atomic yield increment (avoids read-modify-write race)
create or replace function incrementar_yield_entregado(p_id integer, p_delta numeric)
returns void language sql as $$
  update proyectos
  set yield_entregado = yield_entregado + p_delta
  where id = p_id;
$$;

-- Enable Supabase realtime for live frontend updates
alter publication supabase_realtime add table eventos;
alter publication supabase_realtime add table proyectos;

-- Audit Log for Admin Actions
create table if not exists audit_log (
  id bigserial primary key,
  action text not null,
  actor_address text not null,
  target text,
  metadata jsonb,
  tx_hash text unique,
  block_time timestamptz not null,
  recorded_at timestamptz default now()
);

-- Row Level Security to enforce immutability and write-authenticity.
alter table audit_log enable row level security;

drop policy if exists "Allow public read" on audit_log;
create policy "Allow public read" on audit_log for select using (true);

-- Only the indexer's service role may write. The frontend ships the anon key
-- in its JS bundle (VITE_SUPABASE_ANON_KEY), so a permissive `with check (true)`
-- insert policy would let any site visitor forge audit entries directly against
-- the Supabase REST API. The service role bypasses RLS, so scoping the insert
-- policy `to service_role` (and revoking the default table grants below) means
-- anon/authenticated inserts are denied. See #301.
drop policy if exists "Only service role can insert" on audit_log;
create policy "Only service role can insert" on audit_log
  for insert to service_role with check (true);

-- Defense in depth: drop the table-level privileges Supabase grants by default
-- to the public API roles so they cannot write even if a policy regresses.
revoke insert, update, delete on audit_log from anon, authenticated;

create index if not exists idx_audit_log_block_time on audit_log (block_time desc);
create index if not exists idx_audit_log_actor_address on audit_log (actor_address);
create index if not exists idx_audit_log_action on audit_log (action);

-- Faucet Rate Limit
create table if not exists faucet_rate_limit (
  wallet text not null,
  granted_at timestamptz not null default now(),
  ip_hash text,
  primary key (wallet, granted_at)
);
create index if not exists idx_faucet_rate_limit_wallet on faucet_rate_limit (wallet, granted_at desc);

-- Success Stories Evidence
create table if not exists proyecto_evidencia (
  id bigserial primary key,
  proyecto_id integer references proyectos(id) on delete cascade,
  tipo text not null default 'foto',
  titulo text not null default '',
  descripcion text default '',
  url text not null,
  cid text default '',
  uploaded_at timestamptz default now()
);

create index if not exists idx_evidencia_proyecto on proyecto_evidencia (proyecto_id);
create index if not exists idx_evidencia_tipo on proyecto_evidencia (tipo);

-- ─── IP Rate Limiting ────────────────────────────────────────────────────────
-- Shared fixed-window buckets for horizontally scaled API instances.

create table if not exists rate_limit_buckets (
  key          text primary key,
  window_start timestamptz not null,
  count        integer not null default 0,
  expires_at   timestamptz not null,
  updated_at   timestamptz not null default now()
);

create index if not exists rate_limit_buckets_expires_idx on rate_limit_buckets(expires_at);

create table if not exists rate_limit_blocked_events (
  id                    bigserial primary key,
  created_at            timestamptz not null default now(),
  ip                    text,
  scope                 text,
  route                 text,
  bucket_key            text,
  limit_value           integer,
  retry_after_seconds   integer,
  user_agent            text
);

create index if not exists rate_limit_blocked_events_created_idx on rate_limit_blocked_events(created_at desc);
create index if not exists rate_limit_blocked_events_ip_idx on rate_limit_blocked_events(ip);

create table if not exists rate_limit_sse_connections (
  connection_id text primary key,
  key           text not null,
  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now(),
  expires_at    timestamptz not null
);

create index if not exists rate_limit_sse_connections_key_idx on rate_limit_sse_connections(key);
create index if not exists rate_limit_sse_connections_expires_idx on rate_limit_sse_connections(expires_at);

create or replace function consume_rate_limit_bucket(
  p_key text,
  p_limit integer,
  p_window_seconds integer
)
returns jsonb
language plpgsql
as $$
declare
  v_now timestamptz := now();
  v_bucket rate_limit_buckets%rowtype;
begin
  insert into rate_limit_buckets(key, window_start, count, expires_at, updated_at)
  values (p_key, v_now, 1, v_now + make_interval(secs => p_window_seconds), v_now)
  on conflict (key) do update set
    window_start = case
      when rate_limit_buckets.expires_at <= v_now then v_now
      else rate_limit_buckets.window_start
    end,
    count = case
      when rate_limit_buckets.expires_at <= v_now then 1
      else rate_limit_buckets.count + 1
    end,
    expires_at = case
      when rate_limit_buckets.expires_at <= v_now then v_now + make_interval(secs => p_window_seconds)
      else rate_limit_buckets.expires_at
    end,
    updated_at = v_now
  returning * into v_bucket;

  return jsonb_build_object(
    'allowed', v_bucket.count <= p_limit,
    'limit', p_limit,
    'remaining', greatest(p_limit - v_bucket.count, 0),
    'resetAt', floor(extract(epoch from v_bucket.expires_at) * 1000),
    'retryAfter', case when v_bucket.count > p_limit then greatest(ceil(extract(epoch from (v_bucket.expires_at - v_now))), 1) else 0 end
  );
end;
$$;

create or replace function acquire_sse_connection(
  p_key text,
  p_limit integer,
  p_connection_id text,
  p_ttl_seconds integer
)
returns jsonb
language plpgsql
as $$
declare
  v_now timestamptz := now();
  v_active integer;
begin
  perform pg_advisory_xact_lock(hashtext('rl_sse'), hashtext(p_key));
  delete from rate_limit_sse_connections where expires_at <= v_now;

  select count(*) into v_active
  from rate_limit_sse_connections
  where key = p_key;

  if v_active >= p_limit then
    return jsonb_build_object(
      'allowed', false,
      'limit', p_limit,
      'active', v_active,
      'remaining', 0,
      'retryAfter', p_ttl_seconds
    );
  end if;

  insert into rate_limit_sse_connections(connection_id, key, created_at, updated_at, expires_at)
  values (p_connection_id, p_key, v_now, v_now, v_now + make_interval(secs => p_ttl_seconds));

  return jsonb_build_object(
    'allowed', true,
    'limit', p_limit,
    'active', v_active + 1,
    'remaining', greatest(p_limit - (v_active + 1), 0),
    'retryAfter', 0
  );
end;
$$;

create or replace function heartbeat_sse_connection(
  p_connection_id text,
  p_ttl_seconds integer
)
returns void
language sql
as $$
  update rate_limit_sse_connections
  set updated_at = now(),
      expires_at = now() + make_interval(secs => p_ttl_seconds)
  where connection_id = p_connection_id;
$$;

create or replace function release_sse_connection(p_connection_id text)
returns void
language sql
as $$
  delete from rate_limit_sse_connections
  where connection_id = p_connection_id;
$$;

create or replace function cleanup_rate_limit_data(p_blocked_log_retention interval default interval '30 days')
returns void
language sql
as $$
  delete from rate_limit_buckets where expires_at < now() - interval '1 day';
  delete from rate_limit_sse_connections where expires_at < now();
  delete from rate_limit_blocked_events where created_at < now() - p_blocked_log_retention;
$$;

-- ─── Notification system ─────────────────────────────────────────────────────

create table if not exists user_notifications (
  wallet_address        text primary key,
  email                 text not null,
  notifications_enabled boolean not null default true,
  created_at            timestamptz not null default now(),
  updated_at            timestamptz not null default now()
);

create or replace function set_updated_at()
returns trigger language plpgsql as $$
begin
  new.updated_at = now();
  return new;
end;
$$;

drop trigger if exists trg_user_notifications_updated_at on user_notifications;
create trigger trg_user_notifications_updated_at
  before update on user_notifications
  for each row execute function set_updated_at();

create table if not exists project_events (
  id             bigserial primary key,
  event_type     text not null,   -- proyecto_aprobado | proyecto_rechazado | meta_alcanzada | hito_fondeo | yield_disponible | retiro_principal
  project_id     integer not null,
  project_name   text not null,
  owner_wallet   text not null,

  payload        jsonb,
  notified_at    timestamptz,     -- null = pending, set when email sent
  created_at     timestamptz not null default now()
);

create index if not exists idx_project_events_notified
  on project_events (notified_at)
  where notified_at is null;

create index if not exists idx_project_events_owner
  on project_events (owner_wallet);

alter table user_notifications enable row level security;

drop policy if exists "owner can upsert own preferences" on user_notifications;
create policy "owner can upsert own preferences"
  on user_notifications
  for all
  using (true)
  with check (true);

alter table project_events enable row level security;

drop policy if exists "service role full access" on project_events;
create policy "service role full access"
  on project_events
  for all
  using (true)
  with check (true);

-- ─── Monthly reports ─────────────────────────────────────────────────────────

create table if not exists reportes_mensuales (
  id              bigserial primary key,
  wallet_address  text not null references user_notifications(wallet_address),
  periodo         text not null,
  enviado_at      timestamptz not null default now(),
  unique(wallet_address, periodo)
);

create index if not exists idx_reportes_mensuales_periodo
  on reportes_mensuales (periodo);

create index if not exists idx_reportes_mensuales_wallet
  on reportes_mensuales (wallet_address);

create table if not exists yield_snapshots (
  id              bigserial primary key,
  contribuidor    text not null,
  proyecto_id     integer not null references proyectos(id),
  periodo         text not null,
  yield_calculado numeric not null,
  created_at      timestamptz not null default now(),
  unique(contribuidor, proyecto_id, periodo)
);

create index if not exists idx_yield_snapshots_contribuidor
  on yield_snapshots (contribuidor);

create index if not exists idx_yield_snapshots_periodo
  on yield_snapshots (periodo);

alter table user_notifications add column if not exists locale text not null default 'es';

alter table reportes_mensuales enable row level security;
alter table yield_snapshots enable row level security;

drop policy if exists "service role full access reportes" on reportes_mensuales;
create policy "service role full access reportes"
  on reportes_mensuales for all using (true) with check (true);

drop policy if exists "service role full access snapshots" on yield_snapshots;
create policy "service role full access snapshots"
  on yield_snapshots for all using (true) with check (true);
