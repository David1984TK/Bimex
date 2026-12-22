-- SQL test for registrar_evento_indexado. Everything is rolled back at the end.
begin;

insert into proyectos (id, nombre, meta, estado) values (990002, 'Proyecto test eventos', 1000, 'EtapaInicial');

create function pg_temp.aportar(p_tx text, p_monto text, p_retirado boolean, p_ts text)
returns boolean language sql as $$
  select registrar_evento_indexado(
    jsonb_build_object('tipo', 't', 'contract_id', 'C', 'fn_name', 'f', 'data', '[990002]'::jsonb,
                       'ledger', 10, 'tx_hash', p_tx, 'timestamp', p_ts),
    null,
    jsonb_strip_nulls(jsonb_build_object('proyecto_id', 990002, 'contribuidor', 'GALICE',
                                         'monto', p_monto, 'retirado', p_retirado, 'timestamp', p_ts)));
$$;

create function pg_temp.verificar(p_paso text, p_monto numeric, p_retirado boolean, p_activo numeric, p_recaudado numeric)
returns void language plpgsql as $$
declare
  a aportaciones%rowtype;
  p proyectos%rowtype;
begin
  select * into a from aportaciones where proyecto_id = 990002 and contribuidor = 'GALICE';
  select * into p from proyectos where id = 990002;
  if a.monto <> p_monto or a.retirado <> p_retirado
     or p.total_aportado <> p_activo or p.total_recaudado <> p_recaudado then
    raise exception '%: monto=% retirado=% activo=% recaudado=%',
      p_paso, a.monto, a.retirado, p.total_aportado, p.total_recaudado;
  end if;
end $$;

do $$
declare
  v numeric;
begin
  if not pg_temp.aportar('test:1', '100', null, '2026-01-01T00:00:00Z') then
    raise exception 'a new event must return true';
  end if;
  perform pg_temp.verificar('primera aportacion', 100, false, 100, 100);

  -- The event carries the increment, so amounts add up and the date stays.
  perform pg_temp.aportar('test:2', '30', null, '2026-02-01T00:00:00Z');
  perform pg_temp.verificar('segunda aportacion', 130, false, 130, 130);
  if (select "timestamp" from aportaciones where proyecto_id = 990002) <> '2026-01-01T00:00:00Z' then
    raise exception 'a top-up must keep the original date';
  end if;

  -- Re-reading the same event applies nothing.
  if pg_temp.aportar('test:2', '30', null, '2026-02-01T00:00:00Z') then
    raise exception 'a duplicate event must return false';
  end if;
  perform pg_temp.verificar('evento repetido', 130, false, 130, 130);

  perform pg_temp.aportar('test:3', '130', true, '2026-03-01T00:00:00Z');
  perform pg_temp.verificar('retiro', 130, true, 0, 130);

  -- Contributing again after a withdrawal starts over.
  perform pg_temp.aportar('test:4', '40', null, '2026-04-01T00:00:00Z');
  perform pg_temp.verificar('aportacion tras retiro', 40, false, 40, 40);

  -- If an effect fails, the event is not stored either and can be retried.
  begin
    perform pg_temp.aportar('test:5', 'no-numerico', null, '2026-05-01T00:00:00Z');
    raise exception 'an invalid amount must fail';
  exception when invalid_text_representation then null;
  end;
  if exists (select 1 from eventos where tx_hash = 'test:5') then
    raise exception 'a failed event must not be stored';
  end if;

  -- Yield adds up once per event; estado is kept.
  perform registrar_evento_indexado('{"tipo":"y","contract_id":"C","tx_hash":"test:6"}', '{"id":990002,"yield_entregado_delta":"25"}');
  perform registrar_evento_indexado('{"tipo":"y","contract_id":"C","tx_hash":"test:6"}', '{"id":990002,"yield_entregado_delta":"25"}');
  select yield_entregado into v from proyectos where id = 990002 and estado = 'EtapaInicial';
  if v is distinct from 25 then raise exception 'yield expected 25, got %', v; end if;

  -- A project the indexer has never seen, with its audit entry.
  perform registrar_evento_indexado(
    '{"tipo":"cambio_estado","contract_id":"C","tx_hash":"test:7"}',
    '{"id":990003,"estado":"EtapaInicial"}', null,
    '{"action":"aprobar","actor_address":"GADMIN","target":"proyecto_990003","metadata":{},"tx_hash":"test:7","block_time":"2026-01-01T00:00:00Z"}');
  if not exists (select 1 from proyectos where id = 990003 and estado = 'EtapaInicial')
     or not exists (select 1 from audit_log where tx_hash = 'test:7') then
    raise exception 'unknown project or audit entry not stored';
  end if;
end $$;

rollback;
