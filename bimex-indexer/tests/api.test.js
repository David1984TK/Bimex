import { describe, it, expect, vi, beforeEach } from 'vitest';

// ─── Environment MUST be set before any imports that read env vars ─────────
process.env.SUPABASE_URL = 'https://mock.supabase.co';
process.env.SUPABASE_KEY  = 'mockkey';
process.env.STELLAR_RPC_URL = 'https://soroban-testnet.stellar.org';
process.env.TOKEN_MXNE  = 'CA7QYNF7SOWQ3GLR2BGMZEHXR2YW6GKQJ6LMBSEPAMQ';
// Valid Stellar testnet secret key (fake, but passes Keypair.fromSecret validation)
process.env.FAUCET_SECRET = 'SCZANGBA5IOZSBA4K5NKMQ6MBWCQELZUYFQ3HMVH7VLEP6HWLDM3NAR';
process.env.API_PORT = '3009';
process.env.ETHERFUSE_API_KEY = 'test-etherfuse-secret';

// ─── Mock @supabase/supabase-js (prevents real createClient from throwing) ─
vi.mock('@supabase/supabase-js', () => {
  const _mockSub = {
    _activeTable: null,
    _isInsert: false,
    _isDelete: false,
    _walletFilter: null,
    _grantedAtFilter: null,
    _data: null,
    _error: null,
    _rateLimitRecords: [],

    from: vi.fn().mockImplementation(function(table) {
      this._activeTable = table;
      this._isInsert = false;
      this._isDelete = false;
      this._walletFilter = null;
      this._grantedAtFilter = null;
      return this;
    }),
    rpc:    vi.fn(),
    select: vi.fn().mockReturnThis(),
    order:  vi.fn().mockReturnThis(),
    limit:  vi.fn().mockReturnThis(),
    eq:     vi.fn().mockImplementation(function(col, val) {
      if (col === 'wallet') {
        this._walletFilter = val;
      } else if (col === 'granted_at') {
        this._grantedAtFilter = val;
      }
      return this;
    }),
    gte:    vi.fn().mockReturnThis(),
    lte:    vi.fn().mockReturnThis(),
    range:  vi.fn().mockReturnThis(),
    in:     vi.fn().mockReturnThis(),
    single: vi.fn().mockReturnThis(),
    insert: vi.fn().mockImplementation(function(row) {
      this._isInsert = true;
      if (this._activeTable === 'faucet_rate_limit') {
        this._rateLimitRecords.push({
          wallet: row.wallet,
          granted_at: new Date().toISOString(),
        });
      }
      return this;
    }),
    delete: vi.fn().mockImplementation(function() {
      this._isDelete = true;
      return this;
    }),
    then: vi.fn().mockImplementation(function(resolve) {
      if (this._activeTable === 'faucet_rate_limit') {
        if (this._isDelete) {
          const idx = this._rateLimitRecords.findIndex(r => r.wallet === this._walletFilter && r.granted_at === this._grantedAtFilter);
          if (idx !== -1) {
            this._rateLimitRecords.splice(idx, 1);
          }
          return Promise.resolve({ error: null }).then(resolve);
        }
        if (!this._isInsert) {
          // It's a select
          const filtered = this._rateLimitRecords.filter(r => r.wallet === this._walletFilter);
          return Promise.resolve({ data: filtered, error: null }).then(resolve);
        }
      }
      return Promise.resolve({ data: this._data, error: this._error }).then(resolve);
    }),
  };
  return { createClient: () => _mockSub };
});

// ─── Mock @stellar/stellar-sdk ─────────────────────────────────────────────
vi.mock('@stellar/stellar-sdk', () => {
  return {
    Contract: function() { return { call: () => ({}) }; },
    rpc: {
      Server: function() {
        return {
          getAccount: async () => ({ sequence: '123456' }),
          prepareTransaction: async (tx) => ({ ...tx, sign: () => {} }),
          sendTransaction: async () => ({ status: 'PENDING', hash: 'fakehash' }),
          getTransaction: async () => ({ status: 'SUCCESS' }),
        };
      },
      Api: { GetTransactionStatus: { SUCCESS: 'SUCCESS', FAILED: 'FAILED' } },
    },
    TransactionBuilder: function(_account, _opts) {
      return {
        addOperation: function() { return this; },
        setTimeout:   function() { return this; },
        build:        function() { return { sign: function() {} }; },
      };
    },
    Networks:     { TESTNET: 'Test SDF Network ; September 2015' },
    Address:      function() { return { toScVal: () => ({}) }; },
    Keypair:      {
      fromSecret: function() {
        return { publicKey: () => 'GBPUBLICKEY', sign: () => {} };
      },
    },
    nativeToScVal: function() { return {}; },
  };
});

// ─── Import the server (starts listening on port 3009) ─────────────────────
import { isPositiveInt, isStellarAddress } from '../api.js';
import http from 'node:http';
import mockSupabase from '../database.js';

// ─── HTTP helper ───────────────────────────────────────────────────────────
async function req(options, body = null) {
  return new Promise((resolve, reject) => {
    const r = http.request(
      { hostname: '127.0.0.1', port: 3009, ...options },
      (res) => {
        let raw = '';
        res.on('data', (c) => (raw += c));
        res.on('end', () => {
          let parsed;
          try { parsed = JSON.parse(raw); } catch { parsed = raw; }
          resolve({ status: res.statusCode, headers: res.headers, body: parsed });
        });
      }
    );
    r.on('error', reject);
    if (body !== null) {
      r.write(typeof body === 'string' ? body : JSON.stringify(body));
    }
    r.end();
  });
}

async function reqHeaders(options) {
  return new Promise((resolve, reject) => {
    const r = http.request(
      { hostname: '127.0.0.1', port: 3009, ...options },
      (res) => {
        resolve({ status: res.statusCode, headers: res.headers });
        res.destroy();
      }
    );
    r.on('error', reject);
    r.end();
  });
}

function expectSecurityHeaders(headers) {
  expect(headers['x-content-type-options']).toBe('nosniff');
  expect(headers['x-frame-options']).toBe('DENY');
  expect(headers['referrer-policy']).toBe('no-referrer');
}

function expectCacheHeaders(headers, maxAge = 15) {
  const staleRevalidate = maxAge * 2;
  expect(headers['cache-control']).toBe(`public, max-age=${maxAge}, stale-while-revalidate=${staleRevalidate}`);
}

function expectNoCacheHeaders(headers) {
  // 4xx/5xx responses MUST NOT carry Cache-Control
  expect(headers['cache-control']).toBeUndefined();
}

// ─── Tests ─────────────────────────────────────────────────────────────────
describe('api.js REST Endpoints', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockSupabase.from.mockImplementation(function(table) {
      this._activeTable = table;
      this._isInsert = false;
      this._isDelete = false;
      this._walletFilter = null;
      this._grantedAtFilter = null;
      return this;
    });
    mockSupabase._data  = null;
    mockSupabase._error = null;
    mockSupabase._rateLimitRecords.length = 0;
  });

  // ── misc ────────────────────────────────────────────────────────────────
  it('GET /unknown returns 404', async () => {
    const res = await req({ path: '/unknown', method: 'GET' });
    expect(res.status).toBe(404);
    expect(res.body.error).toBe('Not found');
  });

  it('OPTIONS returns CORS preflight headers', async () => {
    const res = await req({ path: '/proyectos', method: 'OPTIONS' });
    expect(res.status).toBe(204);
    expect(res.headers['access-control-allow-methods']).toBe('GET, POST, OPTIONS');
  });

  describe('security headers', () => {
    it('adds the headers to JSON responses', async () => {
      const res = await req({ path: '/unknown', method: 'GET' });

      expectSecurityHeaders(res.headers);
    });

    it('adds the headers to audit CSV downloads', async () => {
      mockSupabase._data = [];

      const res = await req({ path: '/audit?format=csv', method: 'GET' });

      expect(res.headers['content-type']).toBe('text/csv');
      expectSecurityHeaders(res.headers);
    });

    it('adds the headers to SSE streams', async () => {
      const res = await reqHeaders({ path: '/sse', method: 'GET' });

      expect(res.status).toBe(200);
      expect(res.headers['content-type']).toBe('text/event-stream');
      expectSecurityHeaders(res.headers);
    });
  });

  // ── GET /audit CSV injection ─────────────────────────────────────────────
  describe('GET /audit CSV injection protection', () => {
    it('neutralizes formula payloads and escapes quotes in all fields', async () => {
      mockSupabase._data = [
        {
          action: 'CREATE',
          actor_address: 'GABC123',
          target: '=CMD("calc")',
          tx_hash: 'abc123',
          block_time: '2026-01-01',
          metadata: { reason: '+RUN(whoami)' },
        },
        {
          action: 'REJECT',
          actor_address: 'GDEF456',
          target: 'Project,Name',
          tx_hash: 'def456',
          block_time: '2026-01-02',
          metadata: { note: 'has "quotes" inside' },
        },
      ];

      const res = await req({ path: '/audit?format=csv', method: 'GET' });
      expect(res.status).toBe(200);

      const csv = res.body;
      // Formula payload in target neutralized with single-quote prefix
      expect(csv).toContain(`'=CMD(""calc"")`);
      // Commas in target must not break columns — field is quoted
      expect(csv).toContain(`"Project,Name"`);
      // Metadata is JSON-stringified and wrapped in quotes — verify it's present
      expect(csv).toContain('has');
      expect(csv).toContain('quotes');
      // Every data value is wrapped in double quotes
      expect(csv).toContain(`"CREATE"`);
      expect(csv).toContain(`"REJECT"`);
      expect(csv).toContain(`"GABC123"`);
      // The dangerous formula must NOT appear at the start of any CSV field
      const lines = csv.trim().split('\n').slice(1); // skip header
      for (const line of lines) {
        const fields = line.match(/("(""|[^"])*"|[^,]+)/g);
        for (const f of fields) {
          const stripped = f.replace(/^"|"$/g, '').replace(/""/g, '"');
          expect(stripped).not.toMatch(/^[=+\-@]/);
        }
      }
    });

    it('neutralizes @ and - prefixed payloads', async () => {
      mockSupabase._data = [
        {
          action: 'UPDATE',
          actor_address: 'GXYZ',
          target: '-SUM(A1:A10)',
          tx_hash: 'hash1',
          block_time: '2026-02-01',
          metadata: { field: '@SUM(A1:A10)' },
        },
      ];

      const res = await req({ path: '/audit?format=csv', method: 'GET' });
      expect(res.status).toBe(200);

      const csv = res.body;
      // -SUM neutralized
      expect(csv).toContain(`'-SUM(A1:A10)`);
      // @SUM in metadata: JSON-stringified starts with {, so no prefix needed;
      // but verify it's still properly quoted
      expect(csv).toContain(`"@SUM(A1:A10)"`);
    });
  });

  // ── GET /cetes-rate ──────────────────────────────────────────────────────
  describe('GET /cetes-rate', () => {
    it('fetches the CETES rate server-side and caches successful responses', async () => {
      const fetchMock = vi.fn().mockResolvedValue({
        ok: true,
        json: async () => [{ symbol: 'MXN-CETES', apy: 9.62 }],
      });
      vi.stubGlobal('fetch', fetchMock);

      const first = await req({ path: '/cetes-rate', method: 'GET' });
      const second = await req({ path: '/cetes-rate', method: 'GET' });

      expect(first.status).toBe(200);
      expect(first.body).toEqual({ rate: 9.62 });
      expect(first.headers['cache-control']).toBe('public, max-age=300, stale-while-revalidate=600');
      expectSecurityHeaders(first.headers);
      expect(second.body).toEqual({ rate: 9.62 });
      expect(fetchMock).toHaveBeenCalledTimes(1);
      expect(fetchMock).toHaveBeenCalledWith(
        'https://api.sand.etherfuse.com/v1/assets',
        expect.objectContaining({ headers: { Authorization: 'test-etherfuse-secret' } }),
      );
      expect(JSON.stringify(first.body)).not.toContain('test-etherfuse-secret');
      vi.unstubAllGlobals();
    });
  });

  // ── GET /proyectos ───────────────────────────────────────────────────────
  describe('GET /proyectos', () => {
    it('returns 200 and project list with Cache-Control', async () => {
      const projects = [{ id: 1, nombre: 'A' }, { id: 2, nombre: 'B' }];
      mockSupabase._data  = projects;
      mockSupabase._error = null;

      const res = await req({ path: '/proyectos', method: 'GET' });
      expect(res.status).toBe(200);
      expect(res.body).toEqual(projects);
      expectCacheHeaders(res.headers);
    });

    it('returns 500 without Cache-Control when supabase errors', async () => {
      mockSupabase._data  = null;
      mockSupabase._error = { message: 'relation "proyectos" does not exist' };

      const res = await req({ path: '/proyectos', method: 'GET' });
      expect(res.status).toBe(500);
      // Must NOT expose raw Supabase internals to the client
      expect(res.body.error).toBe('Error de base de datos');
      expect(res.body.error).not.toContain('relation');
      // Errors must NOT carry cache headers
      expectNoCacheHeaders(res.headers);
    });
  });

  // ── GET /proyectos/:id ───────────────────────────────────────────────────
  describe('GET /proyectos/:id', () => {
    it('returns 200 with Cache-Control for found project', async () => {
      const project = { id: 5, nombre: 'Test' };
      // .single() is the last call – make it resolve with project
      mockSupabase.single.mockResolvedValue({ data: project, error: null });

      const res = await req({ path: '/proyectos/5', method: 'GET' });
      expect(res.status).toBe(200);
      expect(res.body).toEqual(project);
      expectCacheHeaders(res.headers);
    });

    it('returns 404 on PGRST116 error without Cache-Control', async () => {
      mockSupabase.single.mockResolvedValue({
        data: null,
        error: { code: 'PGRST116', message: 'JSON object requested, multiple (or no) rows returned' },
      });

      const res = await req({ path: '/proyectos/999', method: 'GET' });
      expect(res.status).toBe(404);
      // Must return a safe message, not the raw PostgREST error
      expect(res.body.error).toBe('Proyecto no encontrado');
      expectNoCacheHeaders(res.headers);
    });

    it('returns 400 when :id is not a positive integer (e.g. abc)', async () => {
      const res = await req({ path: '/proyectos/abc', method: 'GET' });
      expect(res.status).toBe(400);
      expect(res.body.error).toBe('El parámetro :id debe ser un entero positivo');
      expectNoCacheHeaders(res.headers);
    });

    it('returns 400 when :id is 0', async () => {
      const res = await req({ path: '/proyectos/0', method: 'GET' });
      expect(res.status).toBe(400);
      expect(res.body.error).toBe('El parámetro :id debe ser un entero positivo');
    });

    it('returns 400 when :id is negative', async () => {
      const res = await req({ path: '/proyectos/-1', method: 'GET' });
      expect(res.status).toBe(400);
    });

    it('returns 400 when :id is decimal', async () => {
      const res = await req({ path: '/proyectos/1.5', method: 'GET' });
      expect(res.status).toBe(400);
    });
  });

  // ── GET /proyectos/:id/aportaciones ──────────────────────────────────────
  describe('GET /proyectos/:id/aportaciones', () => {
    it('returns 400 when :id is not a positive integer', async () => {
      const res = await req({ path: '/proyectos/abc/aportaciones', method: 'GET' });
      expect(res.status).toBe(400);
      expect(res.body.error).toBe('El parámetro :id debe ser un entero positivo');
      expectNoCacheHeaders(res.headers);
    });
  });

  // ── GET /backers/:address/aportaciones ───────────────────────────────────
  describe('GET /backers/:address/aportaciones', () => {
    it('returns 400 when :address is not a valid Stellar address', async () => {
      const res = await req({ path: '/backers/no-es-direccion/aportaciones', method: 'GET' });
      expect(res.status).toBe(400);
      expect(res.body.error).toBe('El parámetro :address debe ser una dirección Stellar válida (G…, 56 caracteres)');
      expectNoCacheHeaders(res.headers);
    });

    it('returns 400 when :address is too short', async () => {
      const res = await req({ path: '/backers/short/aportaciones', method: 'GET' });
      expect(res.status).toBe(400);
    });

    it('returns 400 when :address is a secret key (S...)', async () => {
      const res = await req({ path: '/backers/SABC234567ABCDEF234567ABCDEF234567ABCDEF234567ABCDEF2345/aportaciones', method: 'GET' });
      expect(res.status).toBe(400);
    });

    const direccion = 'GABC234567ABCDEF234567ABCDEF234567ABCDEF234567ABCDEF2345';

    it('returns 200 and the backer\'s aportaciones with Cache-Control', async () => {
      const aportaciones = [
        { id: 1, proyecto_id: 7, contribuidor: direccion, monto: '100', proyectos: { nombre: 'A', estado: 'EnProgreso' } },
      ];
      mockSupabase._data  = aportaciones;
      mockSupabase._error = null;

      const res = await req({ path: `/backers/${direccion}/aportaciones`, method: 'GET' });
      expect(res.status).toBe(200);
      expect(res.body).toEqual(aportaciones);
      expectCacheHeaders(res.headers);
    });

    it('returns 200 and an empty list when the backer has no aportaciones', async () => {
      mockSupabase._data  = [];
      mockSupabase._error = null;

      const res = await req({ path: `/backers/${direccion}/aportaciones`, method: 'GET' });
      expect(res.status).toBe(200);
      expect(res.body).toEqual([]);
      expectCacheHeaders(res.headers);
    });

    it('returns 500 without Cache-Control when supabase errors', async () => {
      mockSupabase._data  = null;
      mockSupabase._error = { message: 'relation "aportaciones" does not exist' };

      const res = await req({ path: `/backers/${direccion}/aportaciones`, method: 'GET' });
      expect(res.status).toBe(500);
      // Must NOT expose raw Supabase internals to the client
      expect(res.body.error).toBe('Error de base de datos');
      expect(res.body.error).not.toContain('relation');
      expectNoCacheHeaders(res.headers);
    });
  });

  // ── GET /eventos ─────────────────────────────────────────────────────────
  describe('GET /eventos', () => {
    it('returns 200 and event list with Cache-Control', async () => {
      const events = [{ tx_hash: 'abc', ledger: 100 }];
      mockSupabase._data  = events;
      mockSupabase._error = null;

      const res = await req({ path: '/eventos', method: 'GET' });
      expect(res.status).toBe(200);
      expect(res.body).toEqual({ data: events });
      expectCacheHeaders(res.headers);
    });
  });

  // ── GET /stats ────────────────────────────────────────────────────────────
  describe('GET /stats', () => {
    it('returns computed stats with Cache-Control', async () => {
      const proyectosData = {
        data: [
          { estado: 'EtapaInicial', total_aportado: '1000', total_recaudado: '1000', yield_entregado: '50',  meta: '5000' },
          { estado: 'Liberado',     total_aportado: '0',    total_recaudado: '2000', yield_entregado: '100', meta: '2000' },
        ],
        error: null,
      };
      const aportacionesData = {
        data: [
          { monto: '1000', retirado: false },
          { monto: '500',  retirado: true  },
        ],
        error: null,
      };

      mockSupabase.from.mockImplementation((table) => {
        if (table === 'proyectos') {
          return { select: () => ({ then: (r) => Promise.resolve(proyectosData).then(r) }) };
        }
        if (table === 'aportaciones') {
          return { select: () => ({ then: (r) => Promise.resolve(aportacionesData).then(r) }) };
        }
      });

      const res = await req({ path: '/stats', method: 'GET' });
      expect(res.status).toBe(200);
      expect(res.body).toEqual({
        total_proyectos:       2,
        activos:               2,
        total_aportado:        3000,
        total_yield:           150,
        capital_activo:        1000,
        numero_contribuidores: 0,
      });
      expectCacheHeaders(res.headers);
    });
  });

  // ── POST /faucet ──────────────────────────────────────────────────────────
  describe('POST /faucet', () => {
    it('returns 400 when body is malformed JSON', async () => {
      const res = await req({ path: '/faucet', method: 'POST' }, 'not-json');
      expect(res.status).toBe(400);
    });

    it('returns 400 when destino is missing', async () => {
      const res = await req({ path: '/faucet', method: 'POST' }, {});
      expect(res.status).toBe(400);
      expect(res.body.error).toMatch(/Falta/);
    });

    it('returns 413 when the body exceeds MAX_BODY_BYTES (64KB)', async () => {
      const cuerpoGigante = JSON.stringify({ destino: 'G' + 'X'.repeat(70 * 1024) });
      const res = await req({ path: '/faucet', method: 'POST' }, cuerpoGigante);
      expect(res.status).toBe(413);
      expect(res.body.error).toBe('Cuerpo demasiado grande');
    });

    it('accepts a body within MAX_BODY_BYTES normally', async () => {
      const wallet = 'GTEST_BODY_WITHIN_LIMIT_' + Date.now();
      const res = await req({ path: '/faucet', method: 'POST' }, { destino: wallet });
      expect(res.status).not.toBe(413);
    });

    it('enforces rate limit – 4th request to same wallet returns 429', { timeout: 15000 }, async () => {
      // Use a unique wallet so it starts fresh
      const wallet = 'GRATE_LIMIT_TEST_' + Date.now();
      // Fire 3 allowed requests (may succeed or error on mint, doesn't matter)
      await req({ path: '/faucet', method: 'POST' }, { destino: wallet });
      await req({ path: '/faucet', method: 'POST' }, { destino: wallet });
      await req({ path: '/faucet', method: 'POST' }, { destino: wallet });

      // 4th call MUST be rate-limited
      const res4 = await req({ path: '/faucet', method: 'POST' }, { destino: wallet });
      expect(res4.status).toBe(429);
      expect(res4.body.error).toMatch(/Límite/);
    });

    it('returns 200 and minting result when mocking works', async () => {
      // Use a unique wallet so rate limit does not apply
      const wallet = 'GTEST_FRESH_WALLET_MINT_' + Date.now();
      const res = await req({ path: '/faucet', method: 'POST' }, { destino: wallet });
      // SDK is mocked to succeed, expect 200
      expect(res.status).toBe(200);
      expect(res.body).toEqual({ exito: true, cantidad: 100 });
    });
  });

  // ── GET /impacto ──────────────────────────────────────────────────────────
  describe('GET /impacto (Issue #396)', () => {
    function makeChain(result) {
      const chain = {};
      chain.select = vi.fn().mockReturnValue(chain);
      chain.eq = vi.fn().mockReturnValue(chain);
      chain.in = vi.fn().mockReturnValue(chain);
      chain.order = vi.fn().mockReturnValue(chain);
      chain.then = vi.fn().mockImplementation((resolve) => Promise.resolve(result).then(resolve));
      return chain;
    }

    it('returns 200 with empty array when no projects are Liberado', async () => {
      mockSupabase.from.mockImplementation(() => makeChain({ data: [], error: null }));

      const res = await req({ path: '/impacto', method: 'GET' });
      expect(res.status).toBe(200);
      expect(res.body).toEqual([]);
      expectCacheHeaders(res.headers);
    });

    it('returns 500 when aportaciones query fails (not silently ignored)', async () => {
      mockSupabase.from.mockImplementation((table) => {
        if (table === 'proyectos') {
          return makeChain({ data: [{ id: 1, estado: 'Liberado', nombre: 'P1' }], error: null });
        }
        if (table === 'aportaciones') {
          return makeChain({ data: null, error: { message: 'connection timeout' } });
        }
        if (table === 'eventos') {
          return makeChain({ data: [], error: null });
        }
        return makeChain({ data: null, error: null });
      });

      const res = await req({ path: '/impacto', method: 'GET' });
      expect(res.status).toBe(500);
      expect(res.body.error).toBe('Error interno del servidor');
      expect(JSON.stringify(res.body)).not.toContain('connection timeout');
      expectNoCacheHeaders(res.headers);
    });

    it('returns 500 when eventos query fails (not silently ignored)', async () => {
      mockSupabase.from.mockImplementation((table) => {
        if (table === 'proyectos') {
          return makeChain({ data: [{ id: 1, estado: 'Liberado', nombre: 'P1' }], error: null });
        }
        if (table === 'aportaciones') {
          return makeChain({ data: [], error: null });
        }
        if (table === 'eventos') {
          return makeChain({ data: null, error: { message: 'table not found' } });
        }
        return makeChain({ data: null, error: null });
      });

      const res = await req({ path: '/impacto', method: 'GET' });
      expect(res.status).toBe(500);
      expect(res.body.error).toBe('Error interno del servidor');
      expect(JSON.stringify(res.body)).not.toContain('table not found');
      expectNoCacheHeaders(res.headers);
    });

    it('filters aportaciones and eventos by liberado project_ids and returns 200', async () => {
      const inCalls = [];
      function makeTrackedChain(result) {
        const chain = {};
        chain.select = vi.fn().mockReturnValue(chain);
        chain.eq = vi.fn().mockReturnValue(chain);
        chain.in = vi.fn().mockImplementation((col, vals) => {
          inCalls.push({ col, vals });
          return chain;
        });
        chain.order = vi.fn().mockReturnValue(chain);
        chain.then = vi.fn().mockImplementation((resolve) => Promise.resolve(result).then(resolve));
        return chain;
      }

      mockSupabase.from.mockImplementation((table) => {
        if (table === 'proyectos') {
          return makeTrackedChain({
            data: [
              { id: 42, nombre: 'Proyecto 42', estado: 'Liberado', total_aportado: '0', total_recaudado: '100', yield_entregado: '10' },
            ],
            error: null,
          });
        }
        if (table === 'aportaciones') {
          return makeTrackedChain({
            data: [
              { proyecto_id: 42, contribuidor: 'GCONTRIB1', monto: '100', retirado: true },
            ],
            error: null,
          });
        }
        if (table === 'eventos') {
          return makeTrackedChain({
            data: [
              { tipo: 'nueva_aportacion', data: [42, 'GCONTRIB1', '100'], tx_hash: 'tx1', ledger: 10, timestamp: '2026-01-01' },
              { tipo: 'retiro_principal', data: [42, 'GCONTRIB1', '100'], tx_hash: 'tx2', ledger: 20, timestamp: '2026-01-02' },
            ],
            error: null,
          });
        }
        return makeTrackedChain({ data: null, error: null });
      });

      const res = await req({ path: '/impacto', method: 'GET' });
      expect(res.status).toBe(200);
      expect(Array.isArray(res.body)).toBe(true);
      expect(res.body.length).toBe(1);
      expect(res.body[0].id).toBe(42);
      expect(res.body[0].total_contribuido).toBe(100);

      // Verify scoping: both aportaciones and eventos MUST be scoped with .in('proyecto_id', [42])
      const scopedAport = inCalls.find(c => c.col === 'proyecto_id' && c.vals.includes(42));
      expect(scopedAport).toBeDefined();
    });
  });

  // ── Columnas explícitas en select (#484) ──────────────────────────────────
  // Strings literales a propósito: fijan el contrato de cada endpoint aunque
  // alguien edite las constantes de columnas.js.
  describe('select con columnas explícitas (#484)', () => {
    const backer = 'GAAZI4TCR3TY5OJHCTJC2A4QSY6CJWJH5IAJTGKIN2ER7LBNVKOCCWN7';

    it.each([
      ['/proyectos', 'proyectos', ['id,dueno,nombre,meta,total_aportado,yield_entregado,estado,motivo_rechazo,created_at']],
      ['/proyectos/7', 'proyectos', ['id,dueno,nombre,meta,total_aportado,yield_entregado,estado,motivo_rechazo,created_at']],
      ['/proyectos/7/aportaciones', 'aportaciones', ['proyecto_id,contribuidor,monto,retirado,timestamp']],
      [`/backers/${backer}/aportaciones`, 'aportaciones', ['proyecto_id,contribuidor,monto,retirado,timestamp,proyectos(nombre,estado)']],
      ['/eventos', 'eventos', ['id,tipo,fn_name,data,ledger,tx_hash,timestamp', { count: 'exact' }]],
      ['/audit', 'audit_log', ['id,action,actor_address,target,metadata,tx_hash,block_time', { count: 'exact' }]],
      ['/audit?format=csv', 'audit_log', ['id,action,actor_address,target,metadata,tx_hash,block_time', { count: 'exact' }]],
    ])('GET %s pide a %s solo las columnas del contrato', async (path, tabla, args) => {
      mockSupabase._data = [];
      // .single() es la última llamada de GET /proyectos/:id.
      mockSupabase.single.mockResolvedValue({ data: { id: 7 }, error: null });

      const res = await req({ path, method: 'GET' });
      expect(res.status).toBe(200);
      expect(mockSupabase.from).toHaveBeenCalledWith(tabla);
      expect(mockSupabase.select).toHaveBeenCalledTimes(1);
      expect(mockSupabase.select.mock.calls[0]).toEqual(args);
    });

    it('GET /audit?format=csv sigue exportando metadata', async () => {
      mockSupabase._data = [{
        id: 1, action: 'aprobar', actor_address: 'GADMIN', target: '7',
        metadata: { proyecto_id: 7 }, tx_hash: 'tx1', block_time: '2026-01-01T00:00:00Z',
      }];

      const res = await req({ path: '/audit?format=csv', method: 'GET' });
      expect(res.status).toBe(200);
      expect(res.body).toContain('"{""proyecto_id"":7}"');
    });

    it('GET /impacto pide solo las columnas que usa, por tabla', async () => {
      const selects = {};
      mockSupabase.from.mockImplementation((tabla) => {
        const chain = {};
        chain.select = vi.fn().mockImplementation((...args) => {
          selects[tabla] = args;
          return chain;
        });
        chain.eq = vi.fn().mockReturnValue(chain);
        chain.in = vi.fn().mockReturnValue(chain);
        chain.order = vi.fn().mockReturnValue(chain);
        const data = tabla === 'proyectos'
          ? [{ id: 42, nombre: 'P42', meta: '500', estado: 'Liberado', yield_entregado: '10', created_at: '2026-01-01', total_recaudado: '100' }]
          : tabla === 'aportaciones'
            ? [{ proyecto_id: 42, monto: '100', retirado: true }]
            : [];
        chain.then = vi.fn().mockImplementation((resolve) => Promise.resolve({ data, error: null }).then(resolve));
        return chain;
      });

      const res = await req({ path: '/impacto', method: 'GET' });
      expect(res.status).toBe(200);
      expect(selects).toEqual({
        proyectos: ['id,nombre,meta,estado,yield_entregado,created_at,total_recaudado'],
        aportaciones: ['proyecto_id,monto,retirado'],
        eventos: ['tipo,data,tx_hash,timestamp'],
      });
      // Los campos calculados no dependen de las columnas descartadas.
      expect(res.body[0].total_recaudado).toBeUndefined();
      expect(res.body[0]).toMatchObject({
        id: 42,
        nombre: 'P42',
        total_contribuido: 100,
        num_contribuidores: 1,
        capital_devuelto: 100,
        porcentaje_devuelto: 100,
        yield_generado: 10,
        timeline: { creacion: '2026-01-01' },
      });
    });
  });
});

describe('Unit: isPositiveInt', () => {
  it.each([
    ['1', true],
    ['42', true],
    ['999', true],
    ['0', false],
    ['-1', false],
    ['abc', false],
    ['1.5', false],
    ['', false],
    ['01', false],
  ])('isPositiveInt(%s) === %s', (input, expected) => {
    expect(isPositiveInt(input)).toBe(expected);
  });
});

describe('Unit: isStellarAddress', () => {
  it('accepts a valid 56-char G… address', async () => {
    expect(isStellarAddress('GABC234567ABCDEF234567ABCDEF234567ABCDEF234567ABCDEF2345')).toBe(true);
  });
  it('rejects lowercase letters', async () => {
    expect(isStellarAddress('gabc234567abcdef234567abcdef234567abcdef234567abcdef2345')).toBe(false);
  });
  it("rejects strings that don't start with G", async () => {
    expect(isStellarAddress('SABC234567ABCDEF234567ABCDEF234567ABCDEF234567ABCDEF2345')).toBe(false);
  });
  it('rejects short strings', async () => {
    expect(isStellarAddress('GABC')).toBe(false);
  });
  it('rejects non-strings', async () => {
    expect(isStellarAddress(123)).toBe(false);
    expect(isStellarAddress(null)).toBe(false);
  });
  it('rejects a plain word', async () => {
    expect(isStellarAddress('no-es-direccion')).toBe(false);
  });
});
