import { describe, it, expect, vi, beforeEach } from 'vitest';
import { processBatch, ledgerDeCursor } from '../processor.js';
import { logger } from '../logger.js';

const CONTRACT_ID = 'CCONTRACT_TEST';

function makeRawEvent({ topic, actor, data, ledger, txHash }) {
  return {
    contract_id: CONTRACT_ID,
    topics: [[topic], [actor]],
    data,
    ledger,
    transaction_hash: txHash,
    created_at: '2026-01-01T00:00:00.000Z',
  };
}

// Mismo formato que el RPC: "<toid>-<índice>", con el ledger en los 32 bits altos.
function cursorRpc(ledger, indice = 4294967295) {
  const toid = (BigInt(ledger) << 32n) | 0xffffffffn;
  return `${String(toid).padStart(19, '0')}-${String(indice).padStart(10, '0')}`;
}

function makeSorobanMock(events, latestLedger = 200, cursor = cursorRpc(latestLedger)) {
  return { getEvents: vi.fn().mockResolvedValue({ events, latestLedger, cursor }) };
}

describe('processor.js — cursor-hold and retry', () => {
  let estado;
  let notificarClientes;

  beforeEach(() => {
    estado = {
      ultimoLedger: 0,
      txProcesadas: 0,
      ultimaActualizacion: null,
      rpcLatencyMs: null,
      escriturasFallidas: 0,
      ledgerAtascado: null,
      ultimoErrorEscritura: null,
      ciclosAtascado: 0,
    };
    notificarClientes = vi.fn();
    vi.spyOn(logger, 'error').mockImplementation(() => {});
    vi.spyOn(logger, 'info').mockImplementation(() => {});
  });

  it('advances cursor when all writes succeed', async () => {
    const records = [
      makeRawEvent({ topic: 'contribuir', actor: 'GAAA', data: [1, '100', '1700000000'], ledger: 10, txHash: 'tx1' }),
      makeRawEvent({ topic: 'aprobar', actor: 'GADMIN', data: [1], ledger: 11, txHash: 'tx2' }),
    ];
    const soroban = makeSorobanMock(records, 11);
    const registrarEvento = vi.fn().mockResolvedValue({ eventoNuevo: true });

    const result = await processBatch(10, {
      soroban,
      contractId: CONTRACT_ID,
      registrarEvento,
      notificarClientes,
      estado,
    });

    expect(result.ok).toBe(true);
    expect(result.cursor).toBe(12);
    expect(registrarEvento).toHaveBeenCalledTimes(2);
    expect(estado.txProcesadas).toBe(2);
    expect(estado.ledgerAtascado).toBeNull();
    expect(soroban.getEvents).toHaveBeenCalledWith(expect.objectContaining({ startLedger: 10 }));
  });

  it('persists the cursor after a successful batch', async () => {
    const records = [
      makeRawEvent({ topic: 'aprobar', actor: 'GADMIN', data: [1], ledger: 11, txHash: 'tx_c' }),
    ];
    const soroban = makeSorobanMock(records, 11);
    const saveCursor = vi.fn().mockResolvedValue();

    const result = await processBatch(10, {
      soroban,
      contractId: CONTRACT_ID,
      registrarEvento: vi.fn().mockResolvedValue({ eventoNuevo: true }),
      notificarClientes,
      estado,
      saveCursor,
    });

    expect(result.ok).toBe(true);
    expect(saveCursor).toHaveBeenCalledWith(12);
  });

  it('does not persist the cursor when a write fails', async () => {
    const records = [
      makeRawEvent({ topic: 'aprobar', actor: 'GADMIN', data: [2], ledger: 21, txHash: 'tx_f' }),
    ];
    const saveCursor = vi.fn().mockResolvedValue();

    const result = await processBatch(20, {
      soroban: makeSorobanMock(records, 21),
      contractId: CONTRACT_ID,
      registrarEvento: vi.fn().mockRejectedValue(new Error('down')),
      notificarClientes,
      estado,
      saveCursor,
    });

    expect(result.ok).toBe(false);
    expect(saveCursor).not.toHaveBeenCalled();
  });

  it('does not rescan ledgers without events after a restart (#480)', async () => {
    // A batch with no contract events still advances and persists the cursor.
    const saveCursor = vi.fn().mockResolvedValue();
    const first = await processBatch(100, {
      soroban: {
        getEvents: vi.fn().mockResolvedValue({ records: [], latestLedger: 105 }),
      },
      contractId: CONTRACT_ID,
      registrarEvento: vi.fn(),
      notificarClientes,
      estado,
      saveCursor,
    });

    expect(first.ok).toBe(true);
    expect(first.cursor).toBe(106);
    expect(saveCursor).toHaveBeenCalledWith(106);
    const persisted = saveCursor.mock.calls[0][0];

    // Simulated restart: read the persisted cursor and resume from it.
    const soroban2 = {
      getEvents: vi.fn().mockResolvedValue({ records: [], latestLedger: 110 }),
    };
    await processBatch(persisted, {
      soroban: soroban2,
      contractId: CONTRACT_ID,
      registrarEvento: vi.fn(),
      notificarClientes,
      estado,
    });
    expect(soroban2.getEvents).toHaveBeenCalledWith(
      expect.objectContaining({ startLedger: 106 }),
    );
  });

  it('does not advance cursor when registrarEvento fails — retryFromLedger is failed event ledger', async () => {
    const records = [
      makeRawEvent({ topic: 'contribuir', actor: 'GAAA', data: [1, '100', '1700000000'], ledger: 20, txHash: 'tx_fail' }),
      makeRawEvent({ topic: 'aprobar', actor: 'GADMIN', data: [2], ledger: 21, txHash: 'tx2' }),
    ];
    const soroban = makeSorobanMock(records, 21);
    const registrarEvento = vi.fn().mockRejectedValue(new Error('Supabase down'));

    const result = await processBatch(20, {
      soroban,
      contractId: CONTRACT_ID,
      registrarEvento,
      notificarClientes,
      estado,
    });

    expect(result.ok).toBe(false);
    expect(result.retryFromLedger).toBe(20);
    expect(result.failedTxHash).toBe('tx_fail');
    // second event in batch must NOT be processed after first failure
    expect(registrarEvento).toHaveBeenCalledTimes(1);
    expect(logger.error).toHaveBeenCalledWith(
      expect.stringContaining('[processor]'),
      expect.objectContaining({ ledger: 20, tx_hash: 'tx_fail' })
    );
    expect(estado.escriturasFallidas).toBe(1);
    expect(estado.ledgerAtascado).toBe(20);
    expect(estado.ultimoErrorEscritura).toMatchObject({ tx_hash: 'tx_fail', ledger: 20 });
    expect(estado.ciclosAtascado).toBe(1);
    expect(estado.txProcesadas).toBe(0);
  });

  it('retries successfully on next cycle after transient failure', async () => {
    const records = [
      makeRawEvent({ topic: 'contribuir', actor: 'GAAA', data: [1, '100', '1700000000'], ledger: 40, txHash: 'tx_retry' }),
    ];

    // first attempt: transient failure
    const soroban1 = makeSorobanMock(records, 40);
    const registrarFalla = vi.fn().mockRejectedValue(new Error('transient'));
    const estado1 = { ...estado };

    const failResult = await processBatch(40, {
      soroban: soroban1,
      contractId: CONTRACT_ID,
      registrarEvento: registrarFalla,
      notificarClientes,
      estado: estado1,
    });
    expect(failResult.ok).toBe(false);
    expect(failResult.retryFromLedger).toBe(40);

    // second attempt: Supabase recovered — same ledger retried, now succeeds
    const soroban2 = makeSorobanMock(records, 40);
    const registrarOk = vi.fn().mockResolvedValue({ eventoNuevo: true });
    const estado2 = estado1; // same estado object simulates persistent indexer

    const okResult = await processBatch(failResult.retryFromLedger, {
      soroban: soroban2,
      contractId: CONTRACT_ID,
      registrarEvento: registrarOk,
            notificarClientes,
      estado: estado2,
    });

    expect(okResult.ok).toBe(true);
    expect(okResult.cursor).toBe(41);
    expect(registrarOk).toHaveBeenCalledTimes(1);
    expect(estado2.ledgerAtascado).toBeNull();
    expect(estado2.ciclosAtascado).toBe(0);
  });

  it('entrega a registrarEvento el evento con sus efectos y no notifica si ya estaba indexado', async () => {
    const records = [
      makeRawEvent({ topic: 'yield', actor: 'GDUENO', data: [10, '250000'], ledger: 50, txHash: 'tx_yield' }),
    ];
    const registrarEvento = vi.fn().mockResolvedValue({ eventoNuevo: false });
    const deps = { soroban: makeSorobanMock(records, 50), contractId: CONTRACT_ID, registrarEvento, notificarClientes, estado };

    const result = await processBatch(50, deps);

    expect(result).toEqual({ ok: true, cursor: 51 });
    expect(registrarEvento).toHaveBeenCalledWith(expect.objectContaining({
      evento: expect.objectContaining({ tx_hash: 'tx_yield' }),
      proyecto: { id: 10, yield_entregado_delta: '250000' },
    }));
    expect(notificarClientes).not.toHaveBeenCalled();

    registrarEvento.mockResolvedValue({ eventoNuevo: true });
    await processBatch(50, deps);
    expect(notificarClientes).toHaveBeenCalledWith('yield_reclamado', { proyectoId: 10, monto: '250000' });
  });

  it('un retiro no se anuncia como contribución ni dispara hitos', async () => {
    const records = [
      makeRawEvent({ topic: 'retiro', actor: 'GAAA', data: [1, '30', '1700000000'], ledger: 50, txHash: 'tx_ret' }),
    ];
    const obtenerProyecto = vi.fn().mockResolvedValue({ meta: 100, total_aportado: 40 });
    await processBatch(50, {
      soroban: makeSorobanMock(records, 50),
      contractId: CONTRACT_ID,
      registrarEvento: vi.fn().mockResolvedValue({ eventoNuevo: true }),
      obtenerProyecto,
      notificarClientes,
      estado,
    });
    expect(notificarClientes.mock.calls).toEqual([['proyecto_actualizado', { id: 1 }]]);
    expect(obtenerProyecto).not.toHaveBeenCalled();
  });

  it('emits alert and tracks stuck cycles on repeated failures', async () => {
    const records = [
      makeRawEvent({ topic: 'contribuir', actor: 'GAAA', data: [1, '100', '1700000000'], ledger: 60, txHash: 'tx_stuck' }),
    ];
    const registrarEvento = vi.fn().mockRejectedValue(new Error('persistent'));

    // simulate 10 consecutive failed cycles
    for (let i = 0; i < 10; i++) {
      await processBatch(60, {
        soroban: makeSorobanMock(records, 60),
        contractId: CONTRACT_ID,
        registrarEvento,
        notificarClientes,
        estado,
      });
    }
    expect(estado.ciclosAtascado).toBe(10);
    expect(estado.escriturasFallidas).toBe(10);
    // escalation alert every 10 cycles
    expect(logger.error).toHaveBeenCalledWith(
      expect.stringContaining('Indexer atascado'),
      expect.objectContaining({ ledger: 60, ciclos: 10 })
    );
  });
});

describe('processor.js — notificaciones por hitos de fondeo', () => {
  let estado;
  let notificarClientes;

  beforeEach(() => {
    estado = {
      ultimoLedger: 0,
      txProcesadas: 0,
      ultimaActualizacion: null,
      rpcLatencyMs: null,
      escriturasFallidas: 0,
      ledgerAtascado: null,
      ultimoErrorEscritura: null,
      ciclosAtascado: 0,
    };
    notificarClientes = vi.fn();
    vi.spyOn(logger, 'error').mockImplementation(() => {});
    vi.spyOn(logger, 'info').mockImplementation(() => {});
  });

  function contribuirEvent({ monto, ledger = 10, txHash = 'tx_hito' } = {}) {
    return makeRawEvent({
      topic: 'contribuir',
      actor: 'GAAA',
      data: [1, String(monto), '1700000000'],
      ledger,
      txHash,
    });
  }

  function depsBase(overrides = {}) {
    return {
      soroban: makeSorobanMock([contribuirEvent({ monto: 30 })], 10),
      contractId: CONTRACT_ID,
      registrarEvento: vi.fn().mockResolvedValue({ eventoNuevo: true }),
      notificarClientes,
      estado,
      ...overrides,
    };
  }

  const hitosEmitidos = () =>
    notificarClientes.mock.calls.filter(([tipo]) => tipo === 'hito_fondeo').map(([, datos]) => datos);

  it('emite hito_fondeo al cruzar el 30% y encola el evento de email', async () => {
    const registrarEventoProyecto = vi.fn().mockResolvedValue();
    const obtenerProyecto = vi
      .fn()
      .mockResolvedValue({ id: 1, meta: 100, total_aportado: 30, nombre: 'Pozo', dueno: 'GOWNER' });

    const result = await processBatch(10, depsBase({ obtenerProyecto, registrarEventoProyecto }));

    expect(result.ok).toBe(true);
    expect(hitosEmitidos()).toHaveLength(1);
    expect(hitosEmitidos()[0]).toMatchObject({ proyectoId: 1, hito: 30, totalAportado: 30, meta: 100 });
    expect(registrarEventoProyecto).toHaveBeenCalledWith(
      expect.objectContaining({ event_type: 'hito_fondeo', project_id: 1, owner_wallet: 'GOWNER' }),
    );
  });

  it('usa meta_alcanzada al cruzar el 100%', async () => {
    const registrarEventoProyecto = vi.fn().mockResolvedValue();
    const obtenerProyecto = vi
      .fn()
      .mockResolvedValue({ id: 1, meta: 100, total_aportado: 100, nombre: 'Pozo', dueno: 'GOWNER' });
    const deps = depsBase({ obtenerProyecto, registrarEventoProyecto });
    deps.soroban = makeSorobanMock([contribuirEvent({ monto: 100, txHash: 'tx_100' })], 10);

    await processBatch(10, deps);

    expect(hitosEmitidos().map((h) => h.hito)).toContain(100);
    expect(registrarEventoProyecto).toHaveBeenCalledWith(
      expect.objectContaining({ event_type: 'meta_alcanzada' }),
    );
  });

  it('no emite hito cuando la contribución no cruza ningún umbral', async () => {
    const obtenerProyecto = vi
      .fn()
      .mockResolvedValue({ id: 1, meta: 100, total_aportado: 31, nombre: 'Pozo', dueno: 'GOWNER' });
    const deps = depsBase({ obtenerProyecto });
    deps.soroban = makeSorobanMock([contribuirEvent({ monto: 1, txHash: 'tx_none' })], 10);

    await processBatch(10, deps);

    expect(hitosEmitidos()).toHaveLength(0);
  });

  it('lee el proyecto una sola vez después de persistir la aportación (total_aportado por trigger)', async () => {
    const orden = [];
    const registrarEvento = vi.fn().mockImplementation(async () => {
      orden.push('aportacion');
      return { eventoNuevo: true };
    });
    const obtenerProyecto = vi.fn().mockImplementation(async () => {
      orden.push('proyecto');
      return { id: 1, meta: 100, total_aportado: 30, nombre: 'Pozo', dueno: 'GOWNER' };
    });

    const result = await processBatch(10, depsBase({ registrarEvento, obtenerProyecto }));

    expect(result.ok).toBe(true);
    expect(obtenerProyecto).toHaveBeenCalledTimes(1);
    expect(orden).toEqual(['aportacion', 'proyecto']);
  });

  it('sin obtenerProyecto no notifica hitos (compatibilidad hacia atrás)', async () => {
    const result = await processBatch(10, depsBase());

    expect(result.ok).toBe(true);
    expect(hitosEmitidos()).toHaveLength(0);
  });

  it('un fallo al leer el proyecto no rompe el procesamiento', async () => {
    const obtenerProyecto = vi.fn().mockRejectedValue(new Error('supabase caído'));

    const result = await processBatch(10, depsBase({ obtenerProyecto }));

    expect(result.ok).toBe(true);
    expect(hitosEmitidos()).toHaveLength(0);
  });

  it('un reintento sobre el mismo evento (eventoNuevo: false) no vuelve a notificar el hito', async () => {
    // El total ya incluye la aportación, así que sin el guard de eventoNuevo el
    // hito del 30% volvería a cruzarse.
    const registrarEventoProyecto = vi.fn().mockResolvedValue();
    const obtenerProyecto = vi
      .fn()
      .mockResolvedValue({ id: 1, meta: 100, total_aportado: 30, nombre: 'Pozo', dueno: 'GOWNER' });

    const result = await processBatch(
      10,
      depsBase({
        obtenerProyecto,
        registrarEventoProyecto,
        registrarEvento: vi.fn().mockResolvedValue({ eventoNuevo: false }),
      }),
    );

    expect(result.ok).toBe(true);
    expect(hitosEmitidos()).toHaveLength(0);
    expect(registrarEventoProyecto).not.toHaveBeenCalled();
  });
});

describe('processor.js — paginación y cursor', () => {
  const evento = (ledger, i) =>
    makeRawEvent({ topic: 'aprobar', actor: 'GADMIN', data: [1], ledger, txHash: `tx_${ledger}_${i}` });
  const pagina = (n, ledger) => Array.from({ length: n }, (_, i) => evento(ledger, i));
  const deps = (soroban, extra = {}) => ({
    soroban,
    contractId: CONTRACT_ID,
    registrarEvento: vi.fn().mockResolvedValue({ eventoNuevo: true }),
    notificarClientes: vi.fn(),
    ...extra,
  });

  beforeEach(() => {
    vi.spyOn(logger, 'error').mockImplementation(() => {});
    vi.spyOn(logger, 'info').mockImplementation(() => {});
  });

  it('ledgerDeCursor extrae el ledger y rechaza otros formatos', () => {
    expect(ledgerDeCursor(cursorRpc(5183145))).toBe(5183145);
    expect(ledgerDeCursor(201)).toBeNull();
    expect(ledgerDeCursor('')).toBeNull();
    expect(ledgerDeCursor(undefined)).toBeNull();
  });

  it('con una página llena pide la siguiente con el cursor y sin startLedger', async () => {
    const corte = cursorRpc(100, 1);
    const getEvents = vi.fn()
      .mockResolvedValueOnce({ events: pagina(200, 100), latestLedger: 150, cursor: corte })
      .mockResolvedValueOnce({ events: pagina(3, 120), latestLedger: 150, cursor: cursorRpc(150) });
    const saveCursor = vi.fn().mockResolvedValue();
    const d = deps({ getEvents }, { saveCursor });

    const result = await processBatch(90, d);

    expect(result).toEqual({ ok: true, cursor: 151 });
    expect(d.registrarEvento).toHaveBeenCalledTimes(203);
    expect(getEvents.mock.calls[0][0]).toMatchObject({ startLedger: 90, limit: 200 });
    expect(getEvents.mock.calls[1][0]).toMatchObject({ cursor: corte, limit: 200 });
    expect(getEvents.mock.calls[1][0]).not.toHaveProperty('startLedger');
    // El ledger 100 pudo quedar cortado: si se reinicia aquí, se vuelve a pedir.
    expect(saveCursor.mock.calls).toEqual([[100], [151]]);
  });

  it('si el RPC solo buscó en parte del rango, sigue desde ahí', async () => {
    const getEvents = vi.fn()
      .mockResolvedValueOnce({ events: [], latestLedger: 15000, cursor: cursorRpc(10000) })
      .mockResolvedValueOnce({ events: pagina(1, 12000), latestLedger: 15000, cursor: cursorRpc(15000) });
    const d = deps({ getEvents });
    expect(await processBatch(1, d)).toEqual({ ok: true, cursor: 15001 });
    expect(d.registrarEvento).toHaveBeenCalledTimes(1);
  });

  it('un fallo al persistir el cursor no detiene el indexado', async () => {
    const saveCursor = vi.fn().mockRejectedValue(new Error('indexer_state no existe'));
    const result = await processBatch(10, deps(makeSorobanMock([evento(10, 0)], 10), { saveCursor }));
    expect(result).toEqual({ ok: true, cursor: 11 });
  });

  it('al día: pedir un ledger que aún no existe no es un error', async () => {
    const soroban = {
      getEvents: vi.fn().mockRejectedValue({ code: -32600, message: 'startLedger must be within the ledger range' }),
      getHealth: vi.fn().mockResolvedValue({ oldestLedger: 1, latestLedger: 100 }),
    };
    expect(await processBatch(101, deps(soroban))).toEqual({ ok: true, cursor: 101 });
    expect(logger.error).not.toHaveBeenCalled();
  });

  it('si el ledger ya expiró en el RPC, registra el hueco y sigue desde el más antiguo', async () => {
    const soroban = {
      getEvents: vi.fn()
        .mockRejectedValueOnce(new Error('startLedger must be within the ledger range'))
        .mockResolvedValueOnce({ events: [], latestLedger: 900, cursor: cursorRpc(900) }),
      getHealth: vi.fn().mockResolvedValue({ oldestLedger: 500, latestLedger: 900 }),
    };
    expect(await processBatch(10, deps(soroban))).toEqual({ ok: true, cursor: 901 });
    expect(soroban.getEvents.mock.calls[1][0]).toMatchObject({ startLedger: 500 });
    expect(logger.error).toHaveBeenCalledWith(expect.any(String), { desde: 10, hasta: 499 });
  });

  it('otros errores del RPC se propagan', async () => {
    const soroban = {
      getEvents: vi.fn().mockRejectedValue(new Error('503')),
      getHealth: vi.fn().mockResolvedValue({ oldestLedger: 1, latestLedger: 100 }),
    };
    await expect(processBatch(50, deps(soroban))).rejects.toThrow('503');
  });
});
