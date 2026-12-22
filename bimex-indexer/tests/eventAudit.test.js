import { describe, it, expect, vi } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import { rpc, xdr, nativeToScVal, scValToNative, Address } from '@stellar/stellar-sdk';
import {
  parseEvent,
  TOPIC_TO_EVENT,
  CONTRACT_EVENT_SYMBOLS,
} from '../eventParser.js';
import { buildEventFilters, processBatch } from '../processor.js';

describe('Event Schema & Audit Tests (Contrato ↔ Indexer)', () => {
  const CONTRACT_ID = 'CCONTRACT1234567890ABCDEFGHIJKLMNOPQRSTUVWXYZ1234';

  it('anti-desfase: todos los eventos emitidos en lib.rs tienen handler en el indexer', () => {
    const libRsPath = path.resolve(process.cwd(), '../bimex/contracts/bimex/src/lib.rs');
    expect(fs.existsSync(libRsPath), `lib.rs should exist at ${libRsPath}`).toBe(true);

    const libRsContent = fs.readFileSync(libRsPath, 'utf8');

    // Extraer todos los symbol_short!(...) publicados en env.events().publish(...)
    const eventPublishRegex = /env\.events\(\)\.publish\(\s*\(\s*(?:soroban_sdk::)?symbol_short!\("([^"]+)"\)/g;
    const emittedSymbols = new Set();
    let match;
    while ((match = eventPublishRegex.exec(libRsContent)) !== null) {
      emittedSymbols.add(match[1]);
    }

    expect(emittedSymbols.size).toBeGreaterThanOrEqual(9);

    for (const sym of emittedSymbols) {
      // 1. Debe estar en CONTRACT_EVENT_SYMBOLS
      expect(
        CONTRACT_EVENT_SYMBOLS,
        `El símbolo '${sym}' emitido en lib.rs debe estar en CONTRACT_EVENT_SYMBOLS`
      ).toContain(sym);

      // 2. Debe estar mapeado en TOPIC_TO_EVENT
      expect(
        TOPIC_TO_EVENT[sym],
        `El símbolo '${sym}' debe tener un tipo de evento definido en TOPIC_TO_EVENT`
      ).toBeDefined();

      // 3. Debe ser procesado sin crashear por parseEvent
      const dummyEvent = {
        contractId: CONTRACT_ID,
        topic: [sym, 'GDLCJGQLXZGDAAT5QGRF6FM2MBEER3FPYGCSVPXYL47G2ABIOX2M2S6K'],
        value: [1, '100', '1700000000'],
        ledger: 100,
        txHash: '0x123',
        ledgerClosedAt: '2026-01-01T00:00:00Z',
      };
      const parsed = parseEvent(dummyEvent, CONTRACT_ID);
      expect(parsed, `parseEvent no debe retornar null para símbolo '${sym}'`).not.toBeNull();
      expect(parsed.evento.fn_name).toBe(sym);
    }
  });

  it('buildEventFilters genera filtros compatibles con los límites de Soroban RPC', () => {
    const filters = buildEventFilters(CONTRACT_ID);
    expect(filters.length).toBeGreaterThan(0);
    expect(filters.length).toBeLessThanOrEqual(5);

    const libRs = fs.readFileSync(path.resolve(process.cwd(), '../bimex/contracts/bimex/src/lib.rs'), 'utf8');
    const alternativas = [];
    for (const f of filters) {
      expect(f.type).toBe('contract');
      expect(f.contractIds).toEqual([CONTRACT_ID]);
      expect(f.topics.length).toBeLessThanOrEqual(5);
      alternativas.push(...f.topics);
    }

    // Cada alternativa es [símbolo, '*', ...] con tantos segmentos como topics
    // publica el contrato: el RPC no devuelve el evento si el número difiere.
    const porSimbolo = Object.fromEntries(alternativas.map(([sym, ...resto]) => {
      expect(resto.every(x => x === '*')).toBe(true);
      return [scValToNative(xdr.ScVal.fromXDR(sym, 'base64')), resto.length + 1];
    }));
    const publicaciones = [...libRs.matchAll(/env\.events\(\)\.publish\(\s*\(([^;]*?)\),\s*(?:\(|[a-z_]+,\s*\)|env)/g)];
    expect(publicaciones.length).toBeGreaterThanOrEqual(9);
    for (const [, topics] of publicaciones) {
      const simbolo = /symbol_short!\("([^"]+)"\)/.exec(topics)[1];
      const segmentos = topics.split(',').filter(x => x.trim()).length;
      expect(porSimbolo[simbolo], `segmentos de '${simbolo}'`).toBe(segmentos);
    }
  });

  it('procesa el fixture real con XDR crudo de Testnet', () => {
    const fixturePath = path.resolve('tests/fixtures/realGetEvents.json');
    const rawFixture = JSON.parse(fs.readFileSync(fixturePath, 'utf8'));

    const [aportarEv, admChgEv, propUpgEv] = rawFixture.events;

    // 1. Validar evento aportar
    const resAportar = parseEvent(aportarEv, CONTRACT_ID);
    expect(resAportar).not.toBeNull();
    expect(resAportar.evento.fn_name).toBe('aportar');
    expect(resAportar.evento.tipo).toBe('nueva_aportacion');
    expect(resAportar.aportacion).toEqual({
      proyecto_id: 10,
      contribuidor: 'GDLCJGQLXZGDAAT5QGRF6FM2MBEER3FPYGCSVPXYL47G2ABIOX2M2S6K',
      monto: '50000000',
      timestamp: '2026-10-14T00:50:00.000Z',
    });

    // 2. Validar evento adm_chg
    const resAdmChg = parseEvent(admChgEv, CONTRACT_ID);
    expect(resAdmChg).not.toBeNull();
    expect(resAdmChg.evento.fn_name).toBe('adm_chg');
    expect(resAdmChg.evento.tipo).toBe('admin_action');
    expect(resAdmChg.audit).toBeDefined();
    expect(resAdmChg.audit.action).toBe('adm_chg');
    expect(resAdmChg.audit.target).toBe('contract');
    expect(resAdmChg.audit.metadata.admin_actual).toBeTruthy();
    expect(resAdmChg.audit.metadata.nuevo_admin).toBeTruthy();

    // 3. Validar evento prop_upg
    const resPropUpg = parseEvent(propUpgEv, CONTRACT_ID);
    expect(resPropUpg).not.toBeNull();
    expect(resPropUpg.evento.fn_name).toBe('prop_upg');
    expect(resPropUpg.evento.tipo).toBe('admin_action');
    expect(resPropUpg.audit).toBeDefined();
    expect(resPropUpg.audit.action).toBe('prop_upg');
    expect(resPropUpg.audit.target).toBe('contract');
    expect(resPropUpg.audit.metadata.new_wasm_hash).toBeTruthy();
  });

  it('processBatch integra eventos reales y alimenta aportaciones y audit_log', async () => {
    const fixturePath = path.resolve('tests/fixtures/realGetEvents.json');
    const rawFixture = JSON.parse(fs.readFileSync(fixturePath, 'utf8'));

    const soroban = {
      getEvents: vi.fn().mockResolvedValue({
        events: rawFixture.events,
        latestLedger: rawFixture.latestLedger,
      }),
    };

    const registrarEvento = vi.fn().mockResolvedValue({ eventoNuevo: true });

    const result = await processBatch(5183145, {
      soroban,
      contractId: CONTRACT_ID,
      registrarEvento,
      notificarClientes: vi.fn(),
    });

    expect(result.ok).toBe(true);
    const registrados = registrarEvento.mock.calls.map(([p]) => p);
    expect(registrados).toHaveLength(3);
    expect(registrados[0].aportacion).toMatchObject({
      proyecto_id: 10,
      contribuidor: 'GDLCJGQLXZGDAAT5QGRF6FM2MBEER3FPYGCSVPXYL47G2ABIOX2M2S6K',
      monto: '50000000',
    });
    expect(registrados.map(p => p.audit?.action)).toEqual([undefined, 'adm_chg', 'prop_upg']);
    // Todo viaja como JSON a Supabase: un BigInt haría fallar la escritura.
    expect(() => JSON.stringify(registrados)).not.toThrow();
  });

  it('indexa a través del cliente real del SDK contra un RPC que aplica los filtros', async () => {
    const contrato = 'CAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAD2KM';
    const backer = 'GDLCJGQLXZGDAAT5QGRF6FM2MBEER3FPYGCSVPXYL47G2ABIOX2M2S6K';
    const b64 = v => v.toXDR('base64');
    const evento = {
      type: 'contract',
      ledger: 100,
      ledgerClosedAt: '2026-10-13T23:30:00Z',
      contractId: contrato,
      id: '0000000429496729600-0000000001',
      txHash: 'ab'.repeat(32),
      topic: [b64(xdr.ScVal.scvSymbol('aportar')), b64(new Address(backer).toScVal())],
      value: b64(xdr.ScVal.scvVec([
        nativeToScVal(7, { type: 'u32' }),
        nativeToScVal(50000000n, { type: 'i128' }),
        nativeToScVal(1791934200n, { type: 'u64' }),
      ])),
    };
    const coincide = ({ filters }) => filters.some(f => f.topics.some(segmentos =>
      segmentos.length === evento.topic.length && segmentos.every((m, i) => m === '*' || m === evento.topic[i])));

    const peticiones = [];
    const servidor = http.createServer(async (req, res) => {
      let cuerpo = '';
      for await (const parte of req) cuerpo += parte;
      const { id, params } = JSON.parse(cuerpo);
      peticiones.push(params);
      res.setHeader('content-type', 'application/json');
      res.end(JSON.stringify({
        jsonrpc: '2.0',
        id,
        result: { latestLedger: 200, cursor: '0000000863288426495-4294967295', events: coincide(params) ? [evento] : [] },
      }));
    });
    await new Promise(r => servidor.listen(0, '127.0.0.1', r));

    try {
      const registrarEvento = vi.fn().mockResolvedValue({ eventoNuevo: true });
      const result = await processBatch(100, {
        soroban: new rpc.Server(`http://127.0.0.1:${servidor.address().port}`, { allowHttp: true }),
        contractId: contrato,
        registrarEvento,
        notificarClientes: vi.fn(),
      });

      expect(result).toEqual({ ok: true, cursor: 201 });
      expect(peticiones).toHaveLength(1);
      expect(peticiones[0]).toMatchObject({ startLedger: 100, pagination: { limit: 200 } });
      expect(JSON.parse(JSON.stringify(registrarEvento.mock.calls[0][0]))).toMatchObject({
        evento: { fn_name: 'aportar', data: [7, '50000000', '1791934200'] },
        aportacion: { proyecto_id: 7, contribuidor: backer, monto: '50000000', timestamp: '2026-10-13T23:30:00.000Z' },
      });
    } finally {
      await new Promise(r => servidor.close(r));
    }
  });

  it('retrocompatibilidad: soporta el formato legado "contribuir"', () => {
    const rawEvent = {
      contract_id: CONTRACT_ID,
      topics: [['contribuir'], ['GDLCJGQLXZGDAAT5QGRF6FM2MBEER3FPYGCSVPXYL47G2ABIOX2M2S6K']],
      data: [1, '1000', '1700000000'],
      ledger: 50,
      transaction_hash: 'tx_legacy',
      created_at: '2025-01-01T00:00:00Z',
    };

    const res = parseEvent(rawEvent, CONTRACT_ID);
    expect(res).not.toBeNull();
    expect(res.evento.tipo).toBe('nueva_aportacion');
    expect(res.aportacion.proyecto_id).toBe(1);
    expect(res.aportacion.monto).toBe('1000');
  });
});
