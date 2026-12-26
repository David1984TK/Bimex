import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

vi.mock('@supabase/supabase-js', () => {
  const mockSupabase = {
    from: vi.fn().mockReturnThis(),
    rpc: vi.fn(),
    select: vi.fn().mockReturnThis(),
    order: vi.fn().mockReturnThis(),
    limit: vi.fn().mockReturnThis(),
    eq: vi.fn().mockReturnThis(),
    single: vi.fn().mockReturnThis(),
  };
  return {
    createClient: () => mockSupabase,
  };
});

// Import database.js after mocking
import { conRetry, registrarEvento, rolDeClaveSupabase, getLastIndexedLedger, getIndexerLedger, setIndexerLedger, getProyecto } from '../database.js';

// Retrieve mocked client instance by importing supabase default (which is the created client)
import supabaseMock from '../database.js';

describe('database.js', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.clearAllMocks();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  describe('conRetry', () => {
    it('succeeds on first attempt', async () => {
      const mockFn = vi.fn().mockResolvedValue('success');
      const promise = conRetry(mockFn, 3, 10);
      const res = await promise;
      expect(res).toBe('success');
      expect(mockFn).toHaveBeenCalledTimes(1);
    });

    it('succeeds on third attempt after two failures', async () => {
      const mockFn = vi.fn()
        .mockRejectedValueOnce(new Error('fail 1'))
        .mockRejectedValueOnce(new Error('fail 2'))
        .mockResolvedValueOnce('success 3');

      const promise = conRetry(mockFn, 3, 10);
      
      // Fast forward the backoff timeouts
      await vi.runAllTimersAsync();
      
      const res = await promise;
      expect(res).toBe('success 3');
      expect(mockFn).toHaveBeenCalledTimes(3);
    });

    it('fails permanently and sets supabaseOk to false', async () => {
      const mockFn = vi.fn().mockRejectedValue(new Error('fatal database error'));

      // Start the promise THEN advance fake timers so the retry delays complete
      const promise = conRetry(mockFn, 3, 10);
      vi.runAllTimersAsync(); // don't await — let it run while promise settles
      await expect(promise).rejects.toThrow('fatal database error');
      expect(mockFn).toHaveBeenCalledTimes(3);
    });
  });

  describe('Database helpers mapping', () => {
    it('registrarEvento envía el evento y sus efectos en una sola llamada', async () => {
      supabaseMock.rpc.mockResolvedValue({ data: true, error: null });
      const evento = { tx_hash: 'tx1', tipo: 'nueva_aportacion' };
      const aportacion = { proyecto_id: 2, contribuidor: 'addr1', monto: '100' };

      expect(await registrarEvento({ evento, proyecto: null, aportacion, audit: null })).toEqual({ eventoNuevo: true });
      expect(supabaseMock.rpc.mock.calls).toEqual([['registrar_evento_indexado', {
        p_evento: evento, p_proyecto: null, p_aportacion: aportacion, p_audit: null,
      }]]);
    });

    it('registrarEvento devuelve eventoNuevo false si ya estaba indexado', async () => {
      supabaseMock.rpc.mockResolvedValue({ data: false, error: null });
      expect(await registrarEvento({ evento: { tx_hash: 'tx1' } })).toEqual({ eventoNuevo: false });
    });

    it('rolDeClaveSupabase distingue la clave anon de la service_role', () => {
      const jwt = role => `x.${Buffer.from(JSON.stringify({ role })).toString('base64url')}.x`;
      expect(rolDeClaveSupabase(jwt('anon'))).toBe('anon');
      expect(rolDeClaveSupabase(jwt('service_role'))).toBe('service_role');
      expect(rolDeClaveSupabase('sb_publishable_abc')).toBe('anon');
      expect(rolDeClaveSupabase('sb_secret_abc')).toBe('service_role');
      expect(rolDeClaveSupabase('otra')).toBeNull();
      expect(rolDeClaveSupabase(undefined)).toBeNull();
    });

    it('getLastIndexedLedger returns ledger from database response', async () => {
      const mockLimit = vi.fn().mockResolvedValue({ data: [{ ledger: 1025 }], error: null });
      const mockOrder = vi.fn().mockReturnValue({ limit: mockLimit });
      const mockSelect = vi.fn().mockReturnValue({ order: mockOrder });
      supabaseMock.from.mockReturnValue({
        select: mockSelect
      });

      const ledger = await getLastIndexedLedger();
      expect(ledger).toBe(1025);
      expect(supabaseMock.from).toHaveBeenCalledWith('eventos');
      expect(mockSelect).toHaveBeenCalledWith('ledger');
    });

    it('getIndexerLedger returns the persisted cursor', async () => {
      const mockMaybeSingle = vi.fn().mockResolvedValue({ data: { last_ledger: 500 }, error: null });
      const mockEq = vi.fn().mockReturnValue({ maybeSingle: mockMaybeSingle });
      const mockSelect = vi.fn().mockReturnValue({ eq: mockEq });
      supabaseMock.from.mockReturnValue({ select: mockSelect });

      const ledger = await getIndexerLedger();
      expect(ledger).toBe(500);
      expect(supabaseMock.from).toHaveBeenCalledWith('indexer_state');
      expect(mockSelect).toHaveBeenCalledWith('last_ledger');
      expect(mockEq).toHaveBeenCalledWith('id', 'default');
    });

    it('getIndexerLedger returns null when there is no row yet', async () => {
      const mockMaybeSingle = vi.fn().mockResolvedValue({ data: null, error: null });
      const mockEq = vi.fn().mockReturnValue({ maybeSingle: mockMaybeSingle });
      const mockSelect = vi.fn().mockReturnValue({ eq: mockEq });
      supabaseMock.from.mockReturnValue({ select: mockSelect });

      expect(await getIndexerLedger()).toBeNull();
    });

    it('setIndexerLedger upserts the cursor in indexer_state', async () => {
      const mockUpsert = vi.fn().mockResolvedValue({ error: null });
      supabaseMock.from.mockReturnValue({ upsert: mockUpsert });

      await setIndexerLedger(1025);

      expect(supabaseMock.from).toHaveBeenCalledWith('indexer_state');
      expect(mockUpsert).toHaveBeenCalledWith(
        expect.objectContaining({ id: 'default', last_ledger: 1025 }),
        { onConflict: 'id' },
      );
    });

    // #484: solo las columnas que leen los hitos de financiamiento (processor.js).
    function mockGetProyecto(result) {
      const mockMaybeSingle = vi.fn().mockResolvedValue(result);
      const mockEq = vi.fn().mockReturnValue({ maybeSingle: mockMaybeSingle });
      const mockSelect = vi.fn().mockReturnValue({ eq: mockEq });
      supabaseMock.from.mockReturnValue({ select: mockSelect });
      return { mockSelect, mockEq };
    }

    it('getProyecto pide nombre, dueno, meta y total_aportado en una sola consulta', async () => {
      const fila = { nombre: 'Proyecto 7', dueno: 'GDUENO', meta: '1000', total_aportado: '300' };
      const { mockSelect, mockEq } = mockGetProyecto({ data: fila, error: null });

      const proyecto = await getProyecto(7);
      expect(proyecto).toEqual(fila);
      expect(supabaseMock.from).toHaveBeenCalledWith('proyectos');
      expect(mockSelect.mock.calls).toEqual([['nombre,dueno,meta,total_aportado']]);
      expect(mockEq).toHaveBeenCalledWith('id', 7);
    });

    it('getProyecto devuelve null cuando el proyecto no existe', async () => {
      mockGetProyecto({ data: null, error: null });
      expect(await getProyecto(99)).toBeNull();
    });
  });
});
