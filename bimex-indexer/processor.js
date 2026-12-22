import { xdr } from '@stellar/stellar-sdk';
import { parseEvent, CONTRACT_EVENT_SYMBOLS } from './eventParser.js';
import { hitosCruzados, payloadHito } from './milestones.js';
import { logger } from './logger.js';

export function buildEventFilters(contractId) {
  const symbols = [...CONTRACT_EVENT_SYMBOLS, 'contribuir'];
  const s = sym => xdr.ScVal.scvSymbol(sym).toXDR('base64');

  const chunks = [];
  for (let i = 0; i < symbols.length; i += 4) {
    chunks.push(symbols.slice(i, i + 4).map(s));
  }

  return chunks.map(chunk => ({
    type: 'contract',
    contractIds: [contractId],
    topics: [chunk, ['*']],
  }));
}

/**
 * Detecta hitos de fondeo (30/50/75/100%) cruzados por una contribución y los
 * notifica (SSE + cola de email en `project_events`).
 *
 * Es best-effort: si `obtenerProyecto` no está inyectado, o falla la lectura,
 * no se notifica nada y el procesamiento continúa. `obtenerProyecto(id)` debe
 * devolver el proyecto con `total_aportado` **incluyendo** ya la aportación
 * recién persistida (ver el wiring en index.js).
 *
 * Idempotencia: si `eventoNuevo` es `false` (el evento `contribuir` ya se
 * había insertado antes — reintento/reindexado tras un fallo parcial), no se
 * notifica nada. El hito se recalcula a partir del total actual en base de
 * datos, no del estado del evento, así que sin este guard un reintento sobre
 * el mismo ledger volvería a emitir el mismo `hito_fondeo` (SSE duplicado y
 * fila duplicada en `project_events`, que no tiene constraint de unicidad).
 */
async function notificarHitosFondeo(aportacion, deps, eventoNuevo) {
  const { obtenerProyecto, registrarEventoProyecto, notificarClientes } = deps;
  if (!obtenerProyecto || !eventoNuevo) return;
  try {
    const proyecto = await obtenerProyecto(aportacion.proyecto_id);
    const meta = Number(proyecto?.meta);
    if (!proyecto || !Number.isFinite(meta) || meta <= 0) return;

    const totalDespues = Number(proyecto.total_aportado ?? 0);
    const totalAntes = totalDespues - Number(aportacion.monto ?? 0);
    const hitos = hitosCruzados(totalAntes, totalDespues, meta);

    for (const hito of hitos) {
      const payload = payloadHito(aportacion.proyecto_id, hito, totalDespues, meta);
      try { notificarClientes('hito_fondeo', payload); } catch (_) {}
      if (registrarEventoProyecto) {
        try {
          await registrarEventoProyecto({
            event_type: hito === 100 ? 'meta_alcanzada' : 'hito_fondeo',
            project_id: aportacion.proyecto_id,
            project_name: proyecto.nombre ?? '',
            owner_wallet: proyecto.dueno ?? '',
            payload,
          });
        } catch (_) {}
      }
    }
  } catch (_) {
    // best-effort: una notificación nunca debe romper el procesamiento
  }
}

/**
 * Procesa un batch de eventos de Soroban con garantía de no avanzar el
 * cursor si alguna escritura a Supabase falla de forma persistente.
 *
 * Idempotency:
 * - insertEvento usa upsert con ignoreDuplicates + count:'exact' y reporta
 *   eventoNuevo. Si el evento ya existía, los incrementos de yield se omiten
 *   para evitar doble conteo al reprocesar tras un fallo parcial.
 * - Las notificaciones de hitos de fondeo (notificarHitosFondeo) también
 *   respetan eventoNuevo: un reintento sobre el mismo evento contribuir no
 *   vuelve a emitir el SSE ni a encolar la fila en project_events.
 * - Todos los demás upserts son idempotentes por onConflict.
 *
 * @param {number} startLedger - ledger desde el que pedir eventos (inclusivo)
 * @param {object} deps - dependencias inyectables (para testabilidad)
 * @param {object} deps.soroban - cliente rpc.Server con getEvents
 * @param {string} deps.contractId
 * @param {Function} deps.insertEvento
 * @param {Function} deps.upsertProyecto
 * @param {Function} deps.upsertAportacion
 * @param {Function} deps.insertAuditLog
 * @param {Function} deps.notificarClientes
 * @param {object} [deps.estado] - objeto mutable para métricas/health
 * @param {Function} [deps.saveCursor] - persiste el cursor al final de un batch exitoso (#480)
 * @returns {Promise<{ok: boolean, cursor?: number, retryFromLedger?: number, failedTxHash?: string, error?: Error}>}
 */
export async function processBatch(startLedger, deps) {
  const {
    soroban,
    contractId,
    insertEvento,
    upsertProyecto,
    upsertAportacion,
    insertAuditLog,
    notificarClientes,
    estado,
    saveCursor,
  } = deps;

  const inicioRpc = Date.now();
  const resp = await soroban.getEvents({
    startLedger,
    filters: buildEventFilters(contractId),
    pagination: { limit: 200 },
  });
  const finRpc = Date.now();
  if (estado) estado.rpcLatencyMs = finRpc - inicioRpc;

  const records = resp.records ?? resp.events ?? [];
  if (estado) {
    estado.ultimoLedger = resp.latestLedger ?? startLedger;
    estado.ultimaActualizacion = new Date().toISOString();
  }

  for (const event of records) {
    const parsed = parseEvent(event, contractId);
    if (!parsed) continue;

    const { evento, proyecto, aportacion, audit } = parsed;

    let eventoNuevo = true;
    try {
      const res = await insertEvento(evento);
      if (res && typeof res.eventoNuevo === 'boolean') {
        eventoNuevo = res.eventoNuevo;
      }

      const isYieldDelta = proyecto && proyecto.yield_entregado_delta != null;
      if (proyecto) {
        if (isYieldDelta && !eventoNuevo) {
          // duplicate yield event already counted — skip increment to keep idempotency
        } else {
          await upsertProyecto(proyecto);
        }
      }
      if (aportacion) await upsertAportacion(aportacion);
      if (audit) await insertAuditLog(audit);
    } catch (err) {
      logger.error('[processor] Escritura fallida, cursor no avanza, se reintentará', {
        ledger: evento.ledger,
        tipo: evento.tipo,
        tx_hash: evento.tx_hash,
        err,
      });
      if (estado) {
        estado.escriturasFallidas = (estado.escriturasFallidas ?? 0) + 1;
        estado.ledgerAtascado = evento.ledger;
        estado.ultimoErrorEscritura = {
          tx_hash: evento.tx_hash,
          tipo: evento.tipo,
          ledger: evento.ledger,
          mensaje: err.message,
          timestamp: new Date().toISOString(),
        };
        estado.ciclosAtascado = (estado.ciclosAtascado ?? 0) + 1;
        if (estado.ciclosAtascado % 10 === 0) {
          logger.error('[processor] Indexer atascado, requiere intervención', {
            ledger: estado.ledgerAtascado,
            ciclos: estado.ciclosAtascado,
          });
        }
      }
      return { ok: false, retryFromLedger: evento.ledger, failedTxHash: evento.tx_hash, error: err };
    }

    // Only after successful writes: update counters and emit SSE
    if (estado) estado.txProcesadas = (estado.txProcesadas ?? 0) + 1;

    if (proyecto) {
      try { notificarClientes('proyecto_actualizado', { id: proyecto.id, estado: proyecto.estado }); } catch (_) {}
    }
    if (aportacion) {
      try { notificarClientes('nueva_contribucion', { proyectoId: aportacion.proyecto_id, monto: aportacion.monto }); } catch (_) {}
      await notificarHitosFondeo(aportacion, deps, eventoNuevo);
    }
    if (audit) {
      try { notificarClientes('admin_action', { action: audit.action, target: audit.target }); } catch (_) {}
    }
    if (evento.tipo === 'yield_reclamado') {
      try { notificarClientes('yield_reclamado', { proyectoId: proyecto?.id ?? null, monto: proyecto?.yield_entregado_delta ?? null }); } catch (_) {}
    }

    logger.info('[processor] evento procesado', {
      tipo: evento.tipo,
      ledger: evento.ledger,
      tx_hash: evento.tx_hash,
    });
  }

  // All events in batch persisted — clear stuck state
  if (estado) {
    estado.ledgerAtascado = null;
    estado.ciclosAtascado = 0;
  }

  const cursor = resp.cursor ?? (resp.latestLedger != null ? resp.latestLedger + 1 : startLedger);
  // Persist the cursor only after every event in the batch was written.
  if (saveCursor) await saveCursor(cursor);
  return { ok: true, cursor };
}
