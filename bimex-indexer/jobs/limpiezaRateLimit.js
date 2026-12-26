#!/usr/bin/env node
/**
 * limpiezaRateLimit.js — Retention cleanup for the Supabase rate-limit tables (#485).
 *
 * Tables and retention (enforced by the SQL function cleanup_rate_limit_data):
 *   rate_limit_buckets          rows expired for more than 1 day (grace period)
 *   rate_limit_sse_connections  rows with expires_at < now() (live slots heartbeat)
 *   rate_limit_blocked_events   rows older than 30 days (stores IP + user agent)
 *   faucet_rate_limit           dropped by migration 20261221000400_rate_limit_retention.sql
 *
 * Scheduling: the indexer process (index.js) starts an in-process scheduler that
 * runs this cleanup every RATE_LIMIT_CLEANUP_INTERVAL_MS (default 6h, first run at
 * startup). The same job can also be invoked standalone from an external cron:
 *
 *   node jobs/limpiezaRateLimit.js
 *   node jobs/limpiezaRateLimit.js --dry-run
 *   node jobs/limpiezaRateLimit.js --batch-size 500 --max-batches 20
 *
 * Environment:
 *   SUPABASE_URL, SUPABASE_KEY               — Supabase connection (service key in prod)
 *   RATE_LIMIT_CLEANUP_ENABLED               — set to "false" to disable the scheduler
 *   RATE_LIMIT_CLEANUP_INTERVAL_MS           — scheduler period (default 21600000 = 6h)
 *   RATE_LIMIT_CLEANUP_BATCH_SIZE            — rows deleted per table per RPC call (default 1000, max 10000)
 *   RATE_LIMIT_CLEANUP_MAX_BATCHES           — safety cap of RPC calls per run (default 50)
 *   RATE_LIMIT_BLOCKED_RETENTION_DAYS        — retention for rate_limit_blocked_events (default 30)
 *   RATE_LIMIT_BUCKET_GRACE_DAYS             — grace after a bucket expires (default 1)
 */

import 'dotenv/config';
import { pathToFileURL } from 'url';
import { createClient } from '@supabase/supabase-js';
import { logger as defaultLogger } from '../logger.js';

export const RETENTION = Object.freeze({
  bucketsGraceDays: 1,
  sseExpiredImmediately: true,
  blockedEventsDays: 30,
});

export const DEFAULTS = Object.freeze({
  batchSize: 1000,
  maxBatches: 50,
  blockedRetentionDays: RETENTION.blockedEventsDays,
  bucketGraceDays: RETENTION.bucketsGraceDays,
  intervalMs: 6 * 60 * 60 * 1000,
});

// Límite de filas por lote que aplica cleanup_rate_limit_data.
const MAX_BATCH_SIZE = 10_000;
// setInterval convierte cualquier valor mayor en 1 ms.
const MAX_INTERVAL_MS = 2 ** 31 - 1;

function positiveInt(raw, fallback, max = Number.MAX_SAFE_INTEGER) {
  const parsed = Number.parseInt(raw ?? '', 10);
  return Number.isFinite(parsed) && parsed > 0 ? Math.min(parsed, max) : fallback;
}

/**
 * Parse CLI flags and environment overrides for the cleanup job.
 * @param {string[]} argv - process.argv-style array
 * @param {object}   env  - environment object (defaults to process.env)
 */
export function parseCleanupArgs(argv = process.argv, env = process.env) {
  const argValue = (flag) => {
    const idx = argv.indexOf(flag);
    return idx !== -1 && argv[idx + 1] && !argv[idx + 1].startsWith('--') ? argv[idx + 1] : undefined;
  };

  return {
    dryRun: argv.includes('--dry-run'),
    batchSize: positiveInt(
      argValue('--batch-size') ?? env.RATE_LIMIT_CLEANUP_BATCH_SIZE,
      DEFAULTS.batchSize,
      MAX_BATCH_SIZE,
    ),
    maxBatches: positiveInt(
      argValue('--max-batches') ?? env.RATE_LIMIT_CLEANUP_MAX_BATCHES,
      DEFAULTS.maxBatches,
    ),
    blockedRetentionDays: positiveInt(
      argValue('--blocked-retention-days') ?? env.RATE_LIMIT_BLOCKED_RETENTION_DAYS,
      DEFAULTS.blockedRetentionDays,
    ),
    bucketGraceDays: positiveInt(
      env.RATE_LIMIT_BUCKET_GRACE_DAYS,
      DEFAULTS.bucketGraceDays,
    ),
    intervalMs: positiveInt(
      env.RATE_LIMIT_CLEANUP_INTERVAL_MS,
      DEFAULTS.intervalMs,
      MAX_INTERVAL_MS,
    ),
  };
}

/**
 * Create a Supabase client from env vars for the cleanup job. Returns null when
 * the connection vars are missing so callers can skip the job gracefully.
 */
export function createCleanupSupabaseClient(env = process.env) {
  if (!env.SUPABASE_URL || !env.SUPABASE_KEY) return null;
  return createClient(env.SUPABASE_URL, env.SUPABASE_KEY);
}

/**
 * Call cleanup_rate_limit_data in batches until every table returns fewer rows
 * than batchSize (or maxBatches is reached). Each RPC call is its own
 * transaction, so locks on the rate-limit tables stay short.
 *
 * Never throws: returns { ok, deleted: { buckets, sse, blocked }, batches, done }.
 */
export async function cleanupRateLimitData({
  supabase,
  batchSize = DEFAULTS.batchSize,
  maxBatches = DEFAULTS.maxBatches,
  blockedRetentionDays = DEFAULTS.blockedRetentionDays,
  bucketGraceDays = DEFAULTS.bucketGraceDays,
  logger = defaultLogger,
} = {}) {
  const totals = { buckets: 0, sse: 0, blocked: 0 };
  let batches = 0;
  let done = false;

  if (!supabase) {
    logger.warn('[rate-limit-cleanup] No Supabase client available; skipping cleanup', {});
    return { ok: false, error: new Error('Missing Supabase client'), deleted: totals, batches, done };
  }

  try {
    while (!done && batches < maxBatches) {
      const { data, error } = await supabase.rpc('cleanup_rate_limit_data', {
        p_blocked_log_retention: `${blockedRetentionDays} days`,
        p_bucket_grace: `${bucketGraceDays} days`,
        p_batch_size: batchSize,
      });
      if (error) throw error;

      const row = Array.isArray(data) ? data[0] : data;
      const deleted = {
        buckets: Number(row?.buckets ?? 0),
        sse: Number(row?.sse ?? 0),
        blocked: Number(row?.blocked ?? 0),
      };
      totals.buckets += deleted.buckets;
      totals.sse += deleted.sse;
      totals.blocked += deleted.blocked;
      batches += 1;

      // `done` lo calcula la función SQL con el lote que realmente aplicó.
      done = row?.done
        ?? (deleted.buckets < batchSize && deleted.sse < batchSize && deleted.blocked < batchSize);
    }

    if (!done) {
      logger.warn('[rate-limit-cleanup] Reached max batches before finishing; remaining rows will be cleaned on the next run', {
        maxBatches,
        deleted: totals,
      });
    }
    logger.info('[rate-limit-cleanup] Cleanup finished', {
      deleted: totals,
      batches,
      done,
      blockedRetentionDays,
      bucketGraceDays,
      batchSize,
    });
    return { ok: true, deleted: totals, batches, done };
  } catch (err) {
    logger.error('[rate-limit-cleanup] Cleanup failed', { err, deleted: totals, batches });
    return { ok: false, error: err, deleted: totals, batches, done };
  }
}

/**
 * Start the periodic cleanup inside the indexer process. Runs once immediately
 * and then every intervalMs. Overlapping runs are skipped. Returns a stop()
 * function that clears the timer.
 */
export function startRateLimitCleanupScheduler({
  supabase,
  intervalMs = DEFAULTS.intervalMs,
  logger = defaultLogger,
  runCleanup = cleanupRateLimitData,
  batchSize = DEFAULTS.batchSize,
  maxBatches = DEFAULTS.maxBatches,
  blockedRetentionDays = DEFAULTS.blockedRetentionDays,
  bucketGraceDays = DEFAULTS.bucketGraceDays,
} = {}) {
  if (!supabase) {
    logger.warn('[rate-limit-cleanup] Scheduler disabled: missing SUPABASE_URL/SUPABASE_KEY', {});
    return () => {};
  }

  let running = false;
  let timer = null;

  const runOnce = async () => {
    if (running) {
      logger.debug('[rate-limit-cleanup] Previous cleanup still running; skipping this tick', {});
      return;
    }
    running = true;
    try {
      await runCleanup({
        supabase,
        batchSize,
        maxBatches,
        blockedRetentionDays,
        bucketGraceDays,
        logger,
      });
    } catch (err) {
      // cleanupRateLimitData already catches; this guards injected runners.
      logger.error('[rate-limit-cleanup] Unexpected cleanup error', { err });
    } finally {
      running = false;
    }
  };

  logger.info('[rate-limit-cleanup] Scheduler started', { intervalMs, batchSize, maxBatches });
  void runOnce();
  timer = setInterval(() => { void runOnce(); }, intervalMs);
  if (typeof timer.unref === 'function') timer.unref();

  return () => {
    if (timer) clearInterval(timer);
    timer = null;
    logger.info('[rate-limit-cleanup] Scheduler stopped', {});
  };
}

async function main(argv = process.argv, env = process.env) {
  const cfg = parseCleanupArgs(argv, env);

  if (cfg.dryRun) {
    defaultLogger.info('[rate-limit-cleanup] Dry run: no rows will be deleted', {
      batchSize: cfg.batchSize,
      maxBatches: cfg.maxBatches,
      blockedRetentionDays: cfg.blockedRetentionDays,
      bucketGraceDays: cfg.bucketGraceDays,
      intervalMs: cfg.intervalMs,
    });
    return { ok: true, dryRun: true };
  }

  const supabase = createCleanupSupabaseClient(env);
  return cleanupRateLimitData({
    supabase,
    batchSize: cfg.batchSize,
    maxBatches: cfg.maxBatches,
    blockedRetentionDays: cfg.blockedRetentionDays,
    bucketGraceDays: cfg.bucketGraceDays,
    logger: defaultLogger,
  });
}

const isMain = process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;
if (isMain) {
  main().then((result) => {
    if (!result.ok) process.exitCode = 1;
  });
}
