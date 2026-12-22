-- SQL test for the proyectos total trigger (#481).
-- Runs after all migrations in CI. Everything is rolled back at the end.

begin;

insert into proyectos (id, nombre, meta, total_aportado, total_recaudado, estado)
values (990001, 'Proyecto test totales', 1000, 0, 0, 'EtapaInicial');

do $$
declare
  v_activo numeric;
  v_recaudado numeric;
begin
  -- Initial state.
  select total_aportado, total_recaudado into v_activo, v_recaudado
  from proyectos where id = 990001;
  if v_activo <> 0 or v_recaudado <> 0 then
    raise exception 'initial totals wrong: activo=%, recaudado=%', v_activo, v_recaudado;
  end if;

  -- Insert two contributions.
  insert into aportaciones (proyecto_id, contribuidor, monto, retirado)
  values
    (990001, 'GALICE', 100, false),
    (990001, 'GBOB', 50, false);

  select total_aportado, total_recaudado into v_activo, v_recaudado
  from proyectos where id = 990001;
  if v_activo <> 150 or v_recaudado <> 150 then
    raise exception 'after inserts expected 150/150, got %/%', v_activo, v_recaudado;
  end if;

  -- Upsert / re-contribution on the same (proyecto_id, contribuidor) row.
  insert into aportaciones (proyecto_id, contribuidor, monto, retirado)
  values (990001, 'GALICE', 120, false)
  on conflict (proyecto_id, contribuidor)
  do update set monto = excluded.monto, retirado = excluded.retirado;

  select total_aportado, total_recaudado into v_activo, v_recaudado
  from proyectos where id = 990001;
  if v_activo <> 170 or v_recaudado <> 170 then
    raise exception 'after upsert expected 170/170, got %/%', v_activo, v_recaudado;
  end if;

  -- Withdrawal: active capital drops, historical total stays.
  update aportaciones
  set retirado = true
  where proyecto_id = 990001 and contribuidor = 'GALICE';

  select total_aportado, total_recaudado into v_activo, v_recaudado
  from proyectos where id = 990001;
  if v_activo <> 50 or v_recaudado <> 170 then
    raise exception 'after withdrawal expected 50/170, got %/%', v_activo, v_recaudado;
  end if;

  -- Reactivation: active capital returns.
  update aportaciones
  set retirado = false
  where proyecto_id = 990001 and contribuidor = 'GALICE';

  select total_aportado, total_recaudado into v_activo, v_recaudado
  from proyectos where id = 990001;
  if v_activo <> 170 or v_recaudado <> 170 then
    raise exception 'after reactivation expected 170/170, got %/%', v_activo, v_recaudado;
  end if;

  -- Delete a withdrawn row: historical total decreases, active does not.
  update aportaciones
  set retirado = true
  where proyecto_id = 990001 and contribuidor = 'GBOB';
  delete from aportaciones
  where proyecto_id = 990001 and contribuidor = 'GBOB';

  select total_aportado, total_recaudado into v_activo, v_recaudado
  from proyectos where id = 990001;
  if v_activo <> 120 or v_recaudado <> 120 then
    raise exception 'after delete expected 120/120, got %/%', v_activo, v_recaudado;
  end if;
end $$;

rollback;
