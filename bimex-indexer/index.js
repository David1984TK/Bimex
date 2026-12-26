import 'dotenv/config';
import http from 'node:http';
import { rpc } from '@stellar/stellar-sdk';
import { registrarEvento, rolDeClaveSupabase, getLastIndexedLedger, getIndexerLedger, setIndexerLedger, countEventsLastHour, supabaseOk, getProyecto, insertProjectEvent } from './database.js';
import { notificarClientes, getSseMetrics } from './sse.js';
import { setCorsHeaders } from './api.js'; // start HTTP + SSE server in the same process
import { processBatch } from './processor.js';
import { logger } from './logger.js';
import { startRateLimitCleanupScheduler, createCleanupSupabaseClient, parseCleanupArgs } from './jobs/limpiezaRateLimit.js';

const RPC_URL         = process.env.STELLAR_RPC_URL;
const CONTRACT_ID     = process.env.CONTRACT_ID;
const START_LEDGER    = parseInt(process.env.START_LEDGER ?? '0', 10);
const POLL_INTERVAL   = parseInt(process.env.POLL_INTERVAL_MS ?? '10000', 10);

const soroban = new rpc.Server(RPC_URL, { allowHttp: false });

export const estadoIndexer = {
  ultimoLedger: 0,
  txProcesadas: 0,
  ultimaActualizacion: null,
  supabaseOk: true,
  rpcLatencyMs: null,
  processStartTime: Date.now(),
  escriturasFallidas: 0,
  ledgerAtascado: null,
  ultimoErrorEscritura: null,
  ciclosAtascado: 0,
};

http.createServer(async (req, res) => {
  if (req.url === '/health') {
    const eventsLastHour = await countEventsLastHour().catch(() => null);
    const uptimeSeconds = Math.floor((Date.now() - estadoIndexer.processStartTime) / 1000);
    const lagSeconds = Math.max(0, Math.floor(Date.now() / 1000) - estadoIndexer.ultimoLedger);
    const sseMetrics = getSseMetrics();
    setCorsHeaders(req, res);
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({
      ok: true,
      lastBlockIndexed: estadoIndexer.ultimoLedger,
      lagSeconds: lagSeconds,
      rpcLatencyMs: estadoIndexer.rpcLatencyMs,
      supabaseOk: supabaseOk,
      eventsLastHour: eventsLastHour ?? 0,
      uptime: uptimeSeconds,
      sseConnections: sseMetrics,
      escriturasFallidas: estadoIndexer.escriturasFallidas,
      ledgerAtascado: estadoIndexer.ledgerAtascado,
      ultimoErrorEscritura: estadoIndexer.ultimoErrorEscritura,
      ciclosAtascado: estadoIndexer.ciclosAtascado,
    }));
    return;
  } else {
    res.writeHead(404, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: 'Not found' }));
  }
}).listen(parseInt(process.env.HEALTH_PORT ?? '3001', 10), () => {
  logger.info('Bimex Indexer Health Server listening', { port: process.env.HEALTH_PORT ?? '3001' });
});

async function getStartLedger() {
  if (START_LEDGER > 0) return START_LEDGER;
  // Explicit cursor from indexer_state (#480): survives ledgers that produced
  // no contract events, so a restart does not rescan them.
  const stored = await getIndexerLedger();
  if (stored != null) {
    estadoIndexer.ultimoLedger = stored;
    return stored;
  }
  // First run after upgrading: fall back to the last event ledger.
  const last = await getLastIndexedLedger();
  if (last) {
    estadoIndexer.ultimoLedger = last;
    return last + 1;
  }
  const latest = await soroban.getLatestLedger();
  estadoIndexer.ultimoLedger = latest.sequence;
  return latest.sequence;
}

async function runOnce(startLedger) {
  const result = await processBatch(startLedger, {
    soroban,
    contractId: CONTRACT_ID,
    registrarEvento,
    notificarClientes,
    estado: estadoIndexer,
    // Funding-milestone notifications: single read of proyectos. The
    // aportaciones trigger keeps total_aportado up to date (#481).
    obtenerProyecto: getProyecto,
    registrarEventoProyecto: insertProjectEvent,
    saveCursor: setIndexerLedger,
  });
  if (result.ok) return result.cursor;
  return result.retryFromLedger;
}

async function run() {
  if (rolDeClaveSupabase(process.env.SUPABASE_KEY) === 'anon') {
    logger.error('SUPABASE_KEY es la clave anon: con RLS activo el indexer no puede escribir. Usa la clave service_role.');
  }

  let cursor = null;
  while (cursor == null) {
    try {
      cursor = await getStartLedger();
    } catch (err) {
      logger.error('No se pudo leer el cursor inicial, se reintentará (¿faltan migraciones?)', { err });
      await new Promise(r => setTimeout(r, POLL_INTERVAL));
    }
  }
  logger.info('Bimex indexer starting', { ledger: cursor });

  while (true) {
    try {
      cursor = await runOnce(cursor);
    } catch (err) {
      logger.error('Poll error', { err });
    }
    await new Promise(r => setTimeout(r, POLL_INTERVAL));
  }
}

if (process.env.NODE_ENV !== 'test') {
  // Retention cleanup for rate_limit_* tables (#485). Runs in-process every
  // RATE_LIMIT_CLEANUP_INTERVAL_MS (default 6h); set RATE_LIMIT_CLEANUP_ENABLED=false
  // to rely on an external cron invoking jobs/limpiezaRateLimit.js instead.
  if (process.env.RATE_LIMIT_CLEANUP_ENABLED !== 'false') {
    const cleanupCfg = parseCleanupArgs(process.argv, process.env);
    startRateLimitCleanupScheduler({
      supabase: createCleanupSupabaseClient(),
      intervalMs: cleanupCfg.intervalMs,
      batchSize: cleanupCfg.batchSize,
      maxBatches: cleanupCfg.maxBatches,
      blockedRetentionDays: cleanupCfg.blockedRetentionDays,
      bucketGraceDays: cleanupCfg.bucketGraceDays,
      logger,
    });
  }
  run();
}

export { runOnce };
