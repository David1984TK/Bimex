-- Atomic event registration for the indexer.
--
-- Stores the event and applies its effects (project, contribution, audit log)
-- in one transaction. Returns false, without applying anything, when tx_hash
-- was already indexed, so the indexer can safely re-read a ledger.
--
-- It replaces separate writes that had two problems:
--   * `aportar` publishes the amount of that contribution, not the backer's
--     total, and the upsert overwrote the previous amount.
--   * if the event was stored but a later write failed, the retry saw a
--     duplicate event and skipped the yield increment.
--
-- Existing rows are not corrected: `eventos` does not store the backer, so past
-- amounts can only be checked against the contract (see
-- docs/migraciones-supabase.md).

create or replace function registrar_evento_indexado(
  p_evento     jsonb,
  p_proyecto   jsonb default null,
  p_aportacion jsonb default null,
  p_audit      jsonb default null
)
returns boolean
language plpgsql
set search_path = public
as $$
declare
  v_proyecto_id integer := coalesce(p_proyecto->>'id', p_aportacion->>'proyecto_id')::integer;
begin
  if p_evento->>'tx_hash' is null then
    raise exception 'registrar_evento_indexado: tx_hash is required';
  end if;

  insert into eventos (tipo, contract_id, fn_name, data, ledger, tx_hash, "timestamp")
  values (
    p_evento->>'tipo',
    p_evento->>'contract_id',
    p_evento->>'fn_name',
    p_evento->'data',
    (p_evento->>'ledger')::bigint,
    p_evento->>'tx_hash',
    (p_evento->>'timestamp')::timestamptz
  )
  on conflict (tx_hash) do nothing;

  if not found then
    return false;
  end if;

  -- The contract emits no event on project creation, so the row may not exist.
  if v_proyecto_id is not null then
    insert into proyectos (id) values (v_proyecto_id) on conflict (id) do nothing;
  end if;

  if p_proyecto is not null then
    update proyectos
    set estado          = coalesce(p_proyecto->>'estado', estado),
        motivo_rechazo  = coalesce(p_proyecto->>'motivo_rechazo', motivo_rechazo),
        yield_entregado = coalesce(yield_entregado, 0)
                          + coalesce((p_proyecto->>'yield_entregado_delta')::numeric, 0)
    where id = v_proyecto_id;
  end if;

  if p_aportacion is not null then
    if coalesce((p_aportacion->>'retirado')::boolean, false) then
      -- A withdrawal always returns the backer's whole principal.
      insert into aportaciones as a (proyecto_id, contribuidor, monto, retirado, "timestamp")
      values (
        v_proyecto_id,
        p_aportacion->>'contribuidor',
        (p_aportacion->>'monto')::numeric,
        true,
        (p_aportacion->>'timestamp')::timestamptz
      )
      on conflict (proyecto_id, contribuidor) do update
      set monto = excluded.monto,
          retirado = true;
    else
      -- Same rules as the contract: a top-up adds to the active amount and
      -- keeps its date; after a withdrawal, the contribution starts over.
      insert into aportaciones as a (proyecto_id, contribuidor, monto, retirado, "timestamp")
      values (
        v_proyecto_id,
        p_aportacion->>'contribuidor',
        (p_aportacion->>'monto')::numeric,
        false,
        (p_aportacion->>'timestamp')::timestamptz
      )
      on conflict (proyecto_id, contribuidor) do update
      set monto = case when coalesce(a.retirado, false) then excluded.monto
                       else coalesce(a.monto, 0) + excluded.monto end,
          "timestamp" = case when coalesce(a.retirado, false) then excluded."timestamp"
                             else coalesce(a."timestamp", excluded."timestamp") end,
          retirado = false;
    end if;
  end if;

  if p_audit is not null then
    insert into audit_log (action, actor_address, target, metadata, tx_hash, block_time)
    values (
      p_audit->>'action',
      p_audit->>'actor_address',
      p_audit->>'target',
      p_audit->'metadata',
      p_audit->>'tx_hash',
      (p_audit->>'block_time')::timestamptz
    )
    on conflict (tx_hash) do nothing;
  end if;

  return true;
end;
$$;
