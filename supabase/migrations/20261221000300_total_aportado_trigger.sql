-- Project totals maintained by trigger (#481).
--
-- Semantics:
--   proyectos.total_aportado  = active capital: sum(monto) of aportaciones
--                               where retirado is false (same meaning as the
--                               contract's total_aportado).
--   proyectos.total_recaudado = historical total collected: sum(monto) of all
--                               aportaciones rows, including withdrawn ones.
--                               A backer who withdraws and contributes again
--                               counts once, with the new amount.
--
-- The trigger adjusts both columns on every insert, update, or delete in
-- aportaciones, including changes to monto and retirado and moves between
-- projects. The backfill below is idempotent.

alter table proyectos
  add column if not exists total_recaudado numeric not null default 0;

create or replace function actualizar_totales_proyecto_por_aportacion()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_old_activo numeric;
  v_new_activo numeric;
  v_old_monto  numeric;
  v_new_monto  numeric;
begin
  if tg_op = 'INSERT' then
    v_new_activo := case when coalesce(new.retirado, false) then 0 else coalesce(new.monto, 0) end;
    v_new_monto  := coalesce(new.monto, 0);

    update proyectos
    set total_aportado  = coalesce(total_aportado, 0) + v_new_activo,
        total_recaudado = coalesce(total_recaudado, 0) + v_new_monto
    where id = new.proyecto_id;

    return new;
  end if;

  if tg_op = 'DELETE' then
    v_old_activo := case when coalesce(old.retirado, false) then 0 else coalesce(old.monto, 0) end;
    v_old_monto  := coalesce(old.monto, 0);

    update proyectos
    set total_aportado  = coalesce(total_aportado, 0) - v_old_activo,
        total_recaudado = coalesce(total_recaudado, 0) - v_old_monto
    where id = old.proyecto_id;

    return old;
  end if;

  -- UPDATE (including upserts on the same proyecto_id, contribuidor row).
  v_old_activo := case when coalesce(old.retirado, false) then 0 else coalesce(old.monto, 0) end;
  v_new_activo := case when coalesce(new.retirado, false) then 0 else coalesce(new.monto, 0) end;
  v_old_monto  := coalesce(old.monto, 0);
  v_new_monto  := coalesce(new.monto, 0);

  if old.proyecto_id is distinct from new.proyecto_id then
    update proyectos
    set total_aportado  = coalesce(total_aportado, 0) - v_old_activo,
        total_recaudado = coalesce(total_recaudado, 0) - v_old_monto
    where id = old.proyecto_id;

    update proyectos
    set total_aportado  = coalesce(total_aportado, 0) + v_new_activo,
        total_recaudado = coalesce(total_recaudado, 0) + v_new_monto
    where id = new.proyecto_id;
  else
    update proyectos
    set total_aportado  = coalesce(total_aportado, 0) + v_new_activo - v_old_activo,
        total_recaudado = coalesce(total_recaudado, 0) + v_new_monto - v_old_monto
    where id = new.proyecto_id;
  end if;

  return new;
end;
$$;

drop trigger if exists trg_aportaciones_totales_proyecto on aportaciones;
create trigger trg_aportaciones_totales_proyecto
  after insert or update or delete on aportaciones
  for each row execute function actualizar_totales_proyecto_por_aportacion();

-- Backfill from the current aportaciones data. It runs after the trigger exists
-- and with writes to aportaciones blocked, so no concurrent contribution is
-- lost or counted twice. The lock is released when this block ends.
do $$
begin
  lock table aportaciones in share row exclusive mode;

  update proyectos p
  set
    total_aportado = coalesce((
      select sum(a.monto)
      from aportaciones a
      where a.proyecto_id = p.id
        and not coalesce(a.retirado, false)
    ), 0),
    total_recaudado = coalesce((
      select sum(a.monto)
      from aportaciones a
      where a.proyecto_id = p.id
    ), 0);
end
$$;

alter table proyectos
  drop constraint if exists proyectos_total_recaudado_check,
  add constraint proyectos_total_recaudado_check
  check (total_recaudado >= 0)
  not valid;
alter table proyectos validate constraint proyectos_total_recaudado_check;

-- Keep the aggregated stats RPC consistent with the column semantics:
-- total_aportado is the historical total collected and capital_activo is the
-- sum of active capital across projects.
create or replace function obtener_stats_agregadas()
returns json
language plpgsql
security definer
set search_path = public
as $$
declare
  v_total_proyectos bigint;
  v_activos bigint;
  v_total_aportado numeric;
  v_total_yield numeric;
  v_capital_activo numeric;
  v_numero_contribuidores bigint;
begin
  select
    count(*),
    count(*) filter (where estado in ('EtapaInicial', 'EnProgreso', 'Liberado')),
    coalesce(sum(total_recaudado), 0),
    coalesce(sum(yield_entregado), 0),
    coalesce(sum(total_aportado), 0)
  into
    v_total_proyectos,
    v_activos,
    v_total_aportado,
    v_total_yield,
    v_capital_activo
  from proyectos;

  select count(distinct contribuidor) filter (where contribuidor is not null)
  into v_numero_contribuidores
  from aportaciones;

  return json_build_object(
    'total_proyectos', coalesce(v_total_proyectos, 0),
    'activos', coalesce(v_activos, 0),
    'total_aportado', coalesce(v_total_aportado, 0),
    'total_yield', coalesce(v_total_yield, 0),
    'capital_activo', coalesce(v_capital_activo, 0),
    'numero_contribuidores', coalesce(v_numero_contribuidores, 0)
  );
end;
$$;
