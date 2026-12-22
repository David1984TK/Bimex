import { describe, it, expect, vi, afterEach } from 'vitest';
import {
  RETENTION,
  DEFAULTS,
  parseCleanupArgs,
  cleanupRateLimitData,
  startRateLimitCleanupScheduler,
  createCleanupSupabaseClient,
} from '../jobs/limpiezaRateLimit.js';

function makeLogger() {
  return { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() };
}

afterEach(() => {
  vi.useRealTimers();
});

describe('limpiezaRateLimit — retention policy constants', () => {
  it('defines retention per table: 1 day bucket grace, SSE immediate, 30 days blocked log', () => {
    expect(RETENTION).toEqual({
      bucketsGraceDays: 1,
      sseExpiredImmediately: true,
      blockedEventsDays: 30,
    });
    expect(DEFAULTS.blockedRetentionDays).toBe(30);
    expect(DEFAULTS.bucketGraceDays).toBe(1);
  });
});

describe('limpiezaRateLimit — parseCleanupArgs', () => {
  it('uses defaults when no args or env are provided', () => {
    const cfg = parseCleanupArgs(['node', 'limpiezaRateLimit.js'], {});
    expect(cfg).toMatchObject({
      dryRun: false,
      batchSize: DEFAULTS.batchSize,
      maxBatches: DEFAULTS.maxBatches,
      blockedRetentionDays: DEFAULTS.blockedRetentionDays,
      bucketGraceDays: DEFAULTS.bucketGraceDays,
      intervalMs: DEFAULTS.intervalMs,
    });
  });

  it('reads env overrides', () => {
    const cfg = parseCleanupArgs(['node', 'x'], {
      RATE_LIMIT_CLEANUP_BATCH_SIZE: '250',
      RATE_LIMIT_CLEANUP_MAX_BATCHES: '7',
      RATE_LIMIT_BLOCKED_RETENTION_DAYS: '14',
      RATE_LIMIT_BUCKET_GRACE_DAYS: '2',
      RATE_LIMIT_CLEANUP_INTERVAL_MS: '60000',
    });
    expect(cfg).toMatchObject({
      batchSize: 250,
      maxBatches: 7,
      blockedRetentionDays: 14,
      bucketGraceDays: 2,
      intervalMs: 60000,
    });
  });

  it('CLI flags win over env and invalid values fall back to defaults', () => {
    const cfg = parseCleanupArgs(
      ['node', 'x', '--dry-run', '--batch-size', '500', '--max-batches', '3', '--blocked-retention-days', '7'],
      { RATE_LIMIT_CLEANUP_BATCH_SIZE: '250', RATE_LIMIT_CLEANUP_MAX_BATCHES: 'abc' },
    );
    expect(cfg.dryRun).toBe(true);
    expect(cfg.batchSize).toBe(500);
    expect(cfg.maxBatches).toBe(3);
    expect(cfg.blockedRetentionDays).toBe(7);
    expect(parseCleanupArgs(['node', 'x'], { RATE_LIMIT_CLEANUP_BATCH_SIZE: '-5' }).batchSize)
      .toBe(DEFAULTS.batchSize);
  });
});

describe('limpiezaRateLimit — cleanupRateLimitData', () => {
  it('calls the RPC with the retention parameters and loops batches until done', async () => {
    const rpc = vi.fn()
      .mockResolvedValueOnce({ data: { buckets: 100, sse: 5, blocked: 100, done: false }, error: null })
      .mockResolvedValueOnce({ data: { buckets: 20, sse: 0, blocked: 3, done: true }, error: null });
    const logger = makeLogger();

    const result = await cleanupRateLimitData({
      supabase: { rpc },
      batchSize: 100,
      maxBatches: 10,
      blockedRetentionDays: 30,
      bucketGraceDays: 1,
      logger,
    });

    expect(rpc).toHaveBeenCalledTimes(2);
    expect(rpc).toHaveBeenCalledWith('cleanup_rate_limit_data', {
      p_blocked_log_retention: '30 days',
      p_bucket_grace: '1 days',
      p_batch_size: 100,
    });
    expect(result).toEqual({
      ok: true,
      deleted: { buckets: 120, sse: 5, blocked: 103 },
      batches: 2,
      done: true,
    });
    expect(logger.info).toHaveBeenCalledWith(
      expect.stringContaining('Cleanup finished'),
      expect.objectContaining({ deleted: { buckets: 120, sse: 5, blocked: 103 }, batches: 2, done: true }),
    );
  });

  it('accepts array-shaped RPC responses (Supabase set-returning semantics)', async () => {
    const rpc = vi.fn().mockResolvedValueOnce({
      data: [{ buckets: 1, sse: 0, blocked: 0, done: true }],
      error: null,
    });
    const result = await cleanupRateLimitData({ supabase: { rpc }, batchSize: 100, logger: makeLogger() });
    expect(result).toMatchObject({ ok: true, deleted: { buckets: 1, sse: 0, blocked: 0 }, done: true });
  });

  it('stops when counts are below the batch size even if done is missing', async () => {
    const rpc = vi.fn().mockResolvedValue({ data: { buckets: 3, sse: 0, blocked: 0 }, error: null });
    const result = await cleanupRateLimitData({ supabase: { rpc }, batchSize: 100, logger: makeLogger() });
    expect(rpc).toHaveBeenCalledTimes(1);
    expect(result).toMatchObject({ ok: true, done: true, batches: 1 });
  });

  it('sigue cuando la función SQL responde done=false aunque los conteos queden bajo el lote pedido', async () => {
    const rpc = vi.fn()
      .mockResolvedValueOnce({ data: { buckets: 10000, sse: 0, blocked: 0, done: false }, error: null })
      .mockResolvedValueOnce({ data: { buckets: 5, sse: 0, blocked: 0, done: true }, error: null });
    const result = await cleanupRateLimitData({ supabase: { rpc }, batchSize: 50000, logger: makeLogger() });
    expect(result).toMatchObject({ ok: true, done: true, batches: 2, deleted: { buckets: 10005 } });
  });

  it('acota el lote al límite del SQL y el intervalo al máximo de setInterval', () => {
    const cfg = parseCleanupArgs(['node', 'x'], {
      RATE_LIMIT_CLEANUP_BATCH_SIZE: '50000',
      RATE_LIMIT_CLEANUP_INTERVAL_MS: '9999999999',
    });
    expect(cfg.batchSize).toBe(10000);
    expect(cfg.intervalMs).toBe(2 ** 31 - 1);
  });

  it('stops at maxBatches and reports done=false when there is still backlog', async () => {
    const rpc = vi.fn().mockResolvedValue({
      data: { buckets: 100, sse: 100, blocked: 100, done: false },
      error: null,
    });
    const logger = makeLogger();
    const result = await cleanupRateLimitData({
      supabase: { rpc },
      batchSize: 100,
      maxBatches: 3,
      logger,
    });
    expect(rpc).toHaveBeenCalledTimes(3);
    expect(result).toMatchObject({
      ok: true,
      done: false,
      batches: 3,
      deleted: { buckets: 300, sse: 300, blocked: 300 },
    });
    expect(logger.warn).toHaveBeenCalled();
  });

  it('returns ok=false and logs on RPC error without throwing', async () => {
    const rpc = vi.fn().mockResolvedValue({ data: null, error: { message: 'boom' } });
    const logger = makeLogger();
    const result = await cleanupRateLimitData({ supabase: { rpc }, logger });
    expect(result.ok).toBe(false);
    expect(result.error).toEqual({ message: 'boom' });
    expect(logger.error).toHaveBeenCalledWith(
      expect.stringContaining('Cleanup failed'),
      expect.objectContaining({ err: { message: 'boom' } }),
    );
  });

  it('returns ok=false when no Supabase client is provided', async () => {
    const logger = makeLogger();
    const result = await cleanupRateLimitData({ supabase: null, logger });
    expect(result.ok).toBe(false);
    expect(logger.warn).toHaveBeenCalled();
  });
});

describe('limpiezaRateLimit — scheduler', () => {
  it('runs immediately, repeats on the interval and stops when stop() is called', async () => {
    vi.useFakeTimers();
    const runCleanup = vi.fn().mockResolvedValue({ ok: true });
    const logger = makeLogger();

    const stop = startRateLimitCleanupScheduler({
      supabase: { rpc: vi.fn() },
      intervalMs: 1000,
      logger,
      runCleanup,
    });

    expect(runCleanup).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(0); // let the initial run settle
    await vi.advanceTimersByTimeAsync(1000);
    expect(runCleanup).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(1000);
    expect(runCleanup).toHaveBeenCalledTimes(3);

    stop();
    await vi.advanceTimersByTimeAsync(5000);
    expect(runCleanup).toHaveBeenCalledTimes(3);
  });

  it('skips a tick while the previous cleanup is still running', async () => {
    vi.useFakeTimers();
    let resolveRun;
    const runCleanup = vi.fn(() => new Promise((resolve) => { resolveRun = resolve; }));
    const logger = makeLogger();

    const stop = startRateLimitCleanupScheduler({
      supabase: { rpc: vi.fn() },
      intervalMs: 1000,
      logger,
      runCleanup,
    });

    expect(runCleanup).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1000);
    expect(runCleanup).toHaveBeenCalledTimes(1);
    expect(logger.debug).toHaveBeenCalled();

    resolveRun({ ok: true });
    await vi.advanceTimersByTimeAsync(0); // settle the first run and clear the `running` flag
    await vi.advanceTimersByTimeAsync(1000);
    expect(runCleanup).toHaveBeenCalledTimes(2);
    stop();
  });

  it('disables itself gracefully when Supabase is not configured', () => {
    const logger = makeLogger();
    const stop = startRateLimitCleanupScheduler({ supabase: null, logger });
    expect(logger.warn).toHaveBeenCalled();
    expect(() => stop()).not.toThrow();
  });

  it('catches unexpected errors thrown by an injected runner', async () => {
    const logger = makeLogger();
    const stop = startRateLimitCleanupScheduler({
      supabase: { rpc: vi.fn() },
      intervalMs: 60000,
      logger,
      runCleanup: vi.fn().mockRejectedValue(new Error('unexpected')),
    });
    await vi.waitFor(() => {
      expect(logger.error).toHaveBeenCalledWith(
        expect.stringContaining('Unexpected cleanup error'),
        expect.objectContaining({ err: expect.any(Error) }),
      );
    });
    stop();
  });
});

describe('limpiezaRateLimit — createCleanupSupabaseClient', () => {
  it('returns null when Supabase env vars are missing', () => {
    expect(createCleanupSupabaseClient({})).toBeNull();
  });

  it('returns a client when SUPABASE_URL and SUPABASE_KEY are set', () => {
    const client = createCleanupSupabaseClient({
      SUPABASE_URL: 'https://mock.supabase.co',
      SUPABASE_KEY: 'mock-key',
    });
    expect(client).toBeTruthy();
    expect(typeof client.rpc).toBe('function');
  });
});
