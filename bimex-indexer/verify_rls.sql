-- verify_rls.sql
-- Verifica que los roles públicos de la API (anon, authenticated) no puedan
-- escribir los datos del indexer ni leer las tablas internas. El frontend lleva
-- la clave anon en su bundle, así que cualquier visitante tiene esos permisos.
--
-- Falla con error si algo no se cumple. Todo corre en una transacción que se
-- revierte, así que no deja filas. Ejecutar con un rol que pueda usar SET ROLE:
--   psql "$SUPABASE_DB_URL" -v ON_ERROR_STOP=1 -f bimex-indexer/verify_rls.sql

begin;

insert into proyectos (id, nombre, estado) values (990101, 'verify_rls', 'EtapaInicial');
insert into audit_log (action, actor_address, target, block_time)
values ('verify_rls', 'G_TEST', 'proyecto_990101', now());

do $$
declare
  rol text;
  t text;
  n bigint;
begin
  -- 1. Escrituras: se comprueban permisos y políticas por separado, porque una
  --    política permisiva puede quedar oculta detrás de un permiso faltante.
  foreach rol in array array['anon', 'authenticated'] loop
    foreach t in array array[
      'proyectos', 'aportaciones', 'eventos', 'proyecto_evidencia', 'audit_log', 'indexer_state',
      'rate_limit_buckets', 'rate_limit_blocked_events', 'rate_limit_sse_connections',
      'project_events', 'reportes_mensuales', 'yield_snapshots', 'user_notifications'
    ] loop
      if not (select relrowsecurity from pg_class where oid = t::regclass) then
        raise exception 'RLS desactivado en %', t;
      end if;
      if has_table_privilege(rol, t, 'INSERT') or has_table_privilege(rol, t, 'UPDATE')
         or has_table_privilege(rol, t, 'DELETE') then
        raise exception '% puede escribir en %', rol, t;
      end if;
      if exists (
        select 1 from pg_policies
        where schemaname = 'public' and tablename = t and cmd <> 'SELECT'
          and (roles && array[rol, 'public']::name[])
      ) then
        raise exception 'Una política de % permite escribir a %', t, rol;
      end if;
    end loop;

    -- 2. Las tablas internas tampoco se pueden leer.
    foreach t in array array[
      'indexer_state', 'rate_limit_buckets', 'rate_limit_blocked_events',
      'rate_limit_sse_connections', 'project_events', 'reportes_mensuales', 'yield_snapshots', 'user_notifications'
    ] loop
      if has_table_privilege(rol, t, 'SELECT') then
        raise exception '% puede leer %', rol, t;
      end if;
    end loop;

    -- 3. Los datos públicos sí se leen: el frontend depende de ello.
    execute format('set local role %I', rol);
    select count(*) into n from proyectos where id = 990101;
    if n <> 1 then raise exception '% no puede leer proyectos', rol; end if;
    select count(*) into n from audit_log where action = 'verify_rls';
    if n <> 1 then raise exception '% no puede leer audit_log', rol; end if;
    perform 1 from aportaciones limit 1;
    perform 1 from proyecto_evidencia limit 1;

    -- 4. Un intento real de escritura y de llamar a la función del indexer.
    begin
      update proyectos set nombre = 'alterado' where id = 990101;
      raise exception '% pudo modificar proyectos', rol;
    exception when insufficient_privilege then null;
    end;
    begin
      perform registrar_evento_indexado('{"tipo":"x","contract_id":"x","tx_hash":"verify_rls"}'::jsonb);
      raise exception '% pudo ejecutar registrar_evento_indexado', rol;
    exception when insufficient_privilege then null;
    end;
    reset role;
  end loop;

  -- 5. El indexer (service_role) sí puede registrar eventos.
  set local role service_role;
  if not registrar_evento_indexado('{"tipo":"x","contract_id":"x","tx_hash":"verify_rls"}'::jsonb) then
    raise exception 'service_role no pudo registrar un evento';
  end if;
  reset role;

  -- 6. audit_log es inmutable: no tiene políticas de UPDATE ni DELETE.
  if exists (
    select 1 from pg_policies
    where schemaname = 'public' and tablename = 'audit_log' and cmd in ('UPDATE', 'DELETE', 'ALL')
  ) then
    raise exception 'audit_log tiene una política que permite modificar o borrar';
  end if;

  raise notice 'OK: RLS verificado';
end
$$;

rollback;
