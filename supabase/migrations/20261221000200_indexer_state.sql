-- Explicit indexer cursor (#480).
-- last_ledger stores the next ledger to request (the cursor returned by the
-- last successful batch). The indexer reads it on startup and falls back to
-- max(eventos.ledger) + 1 only when this table is empty.

create table if not exists indexer_state (
  id          text primary key,
  last_ledger bigint not null,
  updated_at  timestamptz not null default now()
);

alter table indexer_state enable row level security;

-- No policies: anon/authenticated cannot read or write it. The indexer uses
-- the service_role key, which bypasses RLS.
revoke all on indexer_state from anon, authenticated;
