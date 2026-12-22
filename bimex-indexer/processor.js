import { xdr } from '@stellar/stellar-sdk';
import { parseEvent, CONTRACT_EVENT_SYMBOLS } from './eventParser.js';
import { hitosCruzados, payloadHito } from './milestones.js';
import { logger } from './logger.js';

const LIMITE_EVENTOS = 200;
// Tope de páginas por ciclo, para persistir el avance en backfills largos.
const MAX_PAGINAS = 20;
const TOPICS_POR_FILTRO = 5;

// Los topics de un evento deben coincidir en número con los del filtro. Todos
// los eventos del contrato son (símbolo, actor), salvo adm_chg, que agrega el
// nuevo admin.
const SEGMENTOS_EXTRA = { adm_chg: ['*', '*'] };

/**
 * Filtros para `getEvents`. Cada elemento de `topics` es una alternativa
 * completa (un matcher por segmento), no una lista de símbolos por posición.
 */
export function buildEventFilters(contractId) {
  const symbols = [...CONTRACT_EVENT_SYMBOLS, 'contribuir'];
  const topics = symbols.map(sym => [
    xdr.ScVal.scvSymbol(sym).toXDR('base64'),
    ...(SEGMENTOS_EXTRA[sym] ?? ['*']),
  ]);

  const filtros = [];
  for (let i = 0; i < topics.length; i += TOPICS_POR_FILTRO) {
    filtros.push({
      type: 'contract',
      contractIds: [contractId],
      topics: topics.slice(i, i + TOPICS_POR_FILTRO),
    });
  }
  return filtros;
}

/**
 * Ledger codificado en el cursor de `getEvents` ("<toid>-<índice>", con el
 * ledger en los 32 bits altos del toid). Devuelve null si no tiene ese formato.
 */
export function ledgerDeCursor(cursor) {
  const m = typeof cursor === 'string' ? /^(\d+)-\d+$/.exec(cursor) : null;
  return m ? Number(BigInt(m[1]) >> 32n) : null;
}

/**
 * Pide la primera página desde `startLedger`. Si el RPC la rechaza porque el
 * ledger está fuera de su ventana:
 *  - todavía no existe (el indexer está al día): devuelve null.
 *  - ya expiró: registra el hueco y sigue desde el más antiguo disponible, en
 *    vez de repetir para siempre la misma petición inválida.
 */
async function pedirDesdeLedger(soroban, startLedger, filters) {
  const pedir = ledger => soroban.getEvents({ startLedger: ledger, filters, limit: LIMITE_EVENTOS });
  try {
    return await pedir(startLedger);
  } catch (err) {
    const salud = await soroban.getHealth?.().catch(() => null);
    if (!salud) throw err;
    if (startLedger > salud.latestLedger) return null;
    if (startLedger >= salud.oldestLedger) throw err;
    logger.error('[processor] El RPC ya no conserva estos ledgers; sus eventos no se indexaron', {
      desde: startLedger,
      hasta: salud.oldestLedger - 1,
    });
    return pedir(salud.oldestLedger);
  }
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
 * Solo se llama con eventos nuevos (ver `procesarEventos`): el hito se calcula
 * con el total actual, así que repetirlo para un evento ya indexado duplicaría
 * el SSE y la fila en `project_events`, que no tiene constraint de unicidad.
 */
async function notificarHitosFondeo(aportacion, deps) {
  const { obtenerProyecto, registrarEventoProyecto, notificarClientes } = deps;
  if (!obtenerProyecto) return;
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
 * Registra los eventos en orden. Se detiene en el primer fallo y lo devuelve;
 * si todo se escribió, devuelve null.
 */
async function procesarEventos(records, deps) {
  const { contractId, registrarEvento, notificarClientes, estado } = deps;

  for (const event of records) {
    const parsed = parseEvent(event, contractId);
    if (!parsed) continue;

    const { evento, proyecto, aportacion, audit } = parsed;

    let eventoNuevo;
    try {
      ({ eventoNuevo } = await registrarEvento(parsed));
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

    if (estado) estado.txProcesadas = (estado.txProcesadas ?? 0) + 1;
    // Un evento ya indexado no vuelve a notificar a los clientes.
    if (!eventoNuevo) continue;

    if (proyecto) {
      try { notificarClientes('proyecto_actualizado', { id: proyecto.id, estado: proyecto.estado }); } catch (_) {}
    }
    if (aportacion?.retirado) {
      try { notificarClientes('proyecto_actualizado', { id: aportacion.proyecto_id }); } catch (_) {}
    } else if (aportacion) {
      try { notificarClientes('nueva_contribucion', { proyectoId: aportacion.proyecto_id, monto: aportacion.monto }); } catch (_) {}
      await notificarHitosFondeo(aportacion, deps);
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
  return null;
}

/**
 * Procesa los eventos desde `startLedger` hasta el último ledger del RPC (o
 * hasta MAX_PAGINAS páginas), sin avanzar el cursor si una escritura falla.
 *
 * El cursor del RPC es un texto que solo sirve para pedir la página siguiente.
 * Lo que se devuelve y se persiste es siempre un número de ledger, el próximo
 * que hay que pedir.
 *
 * Idempotencia: `registrarEvento` guarda el evento y sus efectos en una sola
 * transacción e indica si era nuevo, así que releer un ledger no duplica
 * montos ni notificaciones.
 *
 * @param {number} startLedger - ledger desde el que pedir eventos (inclusivo)
 * @param {object} deps - dependencias inyectables (para testabilidad)
 * @param {object} deps.soroban - cliente rpc.Server con getEvents y getHealth
 * @param {string} deps.contractId
 * @param {Function} deps.registrarEvento - recibe el resultado de parseEvent y devuelve {eventoNuevo}
 * @param {Function} deps.notificarClientes
 * @param {object} [deps.estado] - objeto mutable para métricas/health
 * @param {Function} [deps.saveCursor] - persiste el cursor tras cada página escrita (#480)
 * @returns {Promise<{ok: boolean, cursor?: number, retryFromLedger?: number, failedTxHash?: string, error?: Error}>}
 */
export async function processBatch(startLedger, deps) {
  const { soroban, contractId, estado, saveCursor } = deps;
  const filters = buildEventFilters(contractId);
  let siguiente = startLedger;
  let token = null;

  for (let pagina = 0; pagina < MAX_PAGINAS; pagina++) {
    const inicioRpc = Date.now();
    const resp = token
      ? await soroban.getEvents({ cursor: token, filters, limit: LIMITE_EVENTOS })
      : await pedirDesdeLedger(soroban, startLedger, filters);
    if (estado) {
      estado.rpcLatencyMs = Date.now() - inicioRpc;
      estado.ultimaActualizacion = new Date().toISOString();
    }
    if (!resp) break;

    const records = resp.events ?? resp.records ?? [];
    const ultimoLedger = resp.latestLedger ?? startLedger;
    if (estado) estado.ultimoLedger = ultimoLedger;

    const fallo = await procesarEventos(records, deps);
    if (fallo) return fallo;

    // Una página llena puede cortar un ledger a la mitad: ese ledger se vuelve
    // a pedir. Si no está llena, el cursor marca hasta dónde buscó el RPC, que
    // en rangos largos puede quedar antes del último ledger.
    const llena = records.length >= LIMITE_EVENTOS;
    const ledgerCursor = ledgerDeCursor(resp.cursor);
    if (ledgerCursor != null) {
      siguiente = Math.min(llena ? ledgerCursor : ledgerCursor + 1, ultimoLedger + 1);
    } else {
      siguiente = llena ? records.at(-1).ledger : ultimoLedger + 1;
    }

    if (saveCursor) {
      // Si no se puede guardar, solo se releen ledgers tras un reinicio.
      try {
        await saveCursor(siguiente);
      } catch (err) {
        logger.error('[processor] No se pudo persistir el cursor', { ledger: siguiente, err });
      }
    }

    if (ledgerCursor == null || resp.cursor === token || (!llena && siguiente > ultimoLedger)) break;
    token = resp.cursor;
  }

  if (estado) {
    estado.ledgerAtascado = null;
    estado.ciclosAtascado = 0;
  }
  return { ok: true, cursor: siguiente };
}
