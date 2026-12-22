import { createClient } from '@supabase/supabase-js';
import { COLUMNAS_PROYECTO_HITOS } from './columnas.js';

const supabase = createClient(
  process.env.SUPABASE_URL,
  process.env.SUPABASE_KEY
);

export let supabaseOk = true;

/**
 * Rol de una clave de Supabase ('anon', 'service_role'), o null si no se puede
 * saber. Cubre las claves JWT y las nuevas `sb_publishable_` / `sb_secret_`.
 */
export function rolDeClaveSupabase(clave) {
  if (!clave) return null;
  if (clave.startsWith('sb_publishable_')) return 'anon';
  if (clave.startsWith('sb_secret_')) return 'service_role';
  try {
    return JSON.parse(Buffer.from(clave.split('.')[1], 'base64url').toString()).role ?? null;
  } catch {
    return null;
  }
}

export async function conRetry(fn, maxIntentos = 3, baseDelayMs = 500) {
  for (let intento = 1; intento <= maxIntentos; intento++) {
    try {
      const result = await fn();
      supabaseOk = true;
      return result;
    } catch (err) {
      if (intento === maxIntentos) {
        supabaseOk = false;
        throw err;
      }
      const delay = baseDelayMs * Math.pow(2, intento - 1);
      console.warn(`Intento ${intento} fallido de base de datos, reintentando en ${delay}ms...`, err.message);
      await new Promise(r => setTimeout(r, delay));
    }
  }
}

/**
 * Guarda un evento y todos sus efectos (proyecto, aportación, audit_log) en una
 * sola transacción, mediante la función SQL `registrar_evento_indexado`.
 * `eventoNuevo` es false si el evento ya estaba indexado; en ese caso no se
 * aplica nada, así que reintentar es seguro.
 */
export async function registrarEvento({ evento, proyecto, aportacion, audit }) {
  return conRetry(async () => {
    const { data, error } = await supabase.rpc('registrar_evento_indexado', {
      p_evento: evento,
      p_proyecto: proyecto ?? null,
      p_aportacion: aportacion ?? null,
      p_audit: audit ?? null,
    });
    if (error) throw error;
    return { eventoNuevo: data === true };
  });
}

export async function getLastIndexedLedger() {
  return conRetry(async () => {
    const { data, error } = await supabase
      .from('eventos')
      .select('ledger')
      .order('ledger', { ascending: false })
      .limit(1);
    if (error) throw error;
    if (!data?.length) return null;
    return data[0].ledger;
  });
}

/**
 * Reads the persisted indexer cursor from `indexer_state` (#480).
 * `last_ledger` is the next ledger to request. Returns null on first run.
 */
export async function getIndexerLedger(id = 'default') {
  return conRetry(async () => {
    const { data, error } = await supabase
      .from('indexer_state')
      .select('last_ledger')
      .eq('id', id)
      .maybeSingle();
    if (error) throw error;
    return data?.last_ledger ?? null;
  });
}

/**
 * Persists the indexer cursor after a successful batch (#480).
 */
export async function setIndexerLedger(ledger, id = 'default') {
  return conRetry(async () => {
    const { error } = await supabase
      .from('indexer_state')
      .upsert({ id, last_ledger: ledger, updated_at: new Date().toISOString() }, { onConflict: 'id' });
    if (error) throw error;
  });
}

export async function countEventsLastHour() {
  const oneHourAgo = new Date(Date.now() - 60 * 60 * 1000).toISOString();
  const { count, error } = await supabase.from('eventos')
    .select('id', { count: 'exact', head: true })
    .gt('timestamp', oneHourAgo);
  if (error) throw error;
  return count ?? 0;
}

/**
 * Reads the project fields used by funding-milestone notifications
 * (`COLUMNAS_PROYECTO_HITOS`). `total_aportado` is maintained by the
 * `aportaciones` trigger (#481), so this is a single-row read with no scan of
 * `aportaciones`. Returns `null` when the project does not exist.
 */
export async function getProyecto(id) {
  return conRetry(async () => {
    const { data, error } = await supabase
      .from('proyectos')
      .select(COLUMNAS_PROYECTO_HITOS)
      .eq('id', id)
      .maybeSingle();
    if (error) throw error;
    return data ?? null;
  });
}

/**
 * Queues a notification event for the email pipeline (Resend) via the
 * `project_events` table. See `supabase/migrations/`.
 */
export async function insertProjectEvent(evento) {
  return conRetry(async () => {
    const { error } = await supabase.from('project_events').insert(evento);
    if (error) throw error;
  });
}

export default supabase;
