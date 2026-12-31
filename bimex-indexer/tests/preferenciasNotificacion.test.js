import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { Keypair } from '@stellar/stellar-sdk';

process.env.STELLAR_RPC_URL = 'https://soroban-testnet.stellar.org';
process.env.API_PORT = '3019';

const { tabla } = vi.hoisted(() => ({ tabla: {} }));
vi.mock('../database.js', () => ({ default: { from: vi.fn(() => tabla), rpc: vi.fn() } }));

import supabase from '../database.js';
import { _resetRateLimiterForTests } from '../rateLimiter.js';
import { mensajePreferencias, VIGENCIA_FIRMA_MS } from '../preferenciasNotificacion.js';

const duena = Keypair.random();
const intrusa = Keypair.random();

function solicitud(campos = {}, firmante = duena) {
  const datos = { accion: 'consultar', direccion: duena.publicKey(), emitido: new Date().toISOString(), ...campos };
  return { ...datos, firma: Buffer.from(firmante.signMessage(mensajePreferencias(datos))).toString('base64') };
}

async function post(body) {
  const res = await fetch('http://127.0.0.1:3019/notificaciones', { method: 'POST', body: JSON.stringify(body) });
  return { status: res.status, body: await res.json() };
}

describe('POST /notificaciones', () => {
  beforeAll(async () => {
    await import('../api.js');
    await vi.waitFor(() => fetch('http://127.0.0.1:3019/no-existe'));
  });
  afterAll(() => vi.restoreAllMocks());

  beforeEach(() => {
    _resetRateLimiterForTests();
    supabase.from.mockClear();
    const filtro = {
      maybeSingle: vi.fn(async () => ({ data: { email: 'ana@example.com', notifications_enabled: true }, error: null })),
      then: (ok) => Promise.resolve({ error: null }).then(ok),
    };
    tabla.eq = vi.fn(() => filtro);
    tabla.select = vi.fn(() => tabla);
    tabla.update = vi.fn(() => tabla);
    tabla.upsert = vi.fn(async () => ({ error: null }));
  });

  // Mismo texto que en bimex-frontend/src/test/notificaciones.test.js.
  it('arma el texto acordado con el frontend', () => {
    const base = { direccion: 'GABC', emitido: '2026-12-22T00:00:00.000Z' };
    expect(mensajePreferencias({ ...base, accion: 'consultar' })).toBe(
      'Bimex - Consultar mis notificaciones por correo\nCuenta: GABC\nFecha: 2026-12-22T00:00:00.000Z');
    expect(mensajePreferencias({ ...base, accion: 'guardar', email: 'ana@example.com', activas: true })).toBe(
      'Bimex - Guardar mis notificaciones por correo\nCorreo: ana@example.com\nNotificaciones: activadas\nCuenta: GABC\nFecha: 2026-12-22T00:00:00.000Z');
    expect(mensajePreferencias({ ...base, accion: 'guardar', email: '', activas: false })).toContain('Correo: -\nNotificaciones: desactivadas');
  });

  it('devuelve las preferencias a la cuenta que firmó', async () => {
    const res = await post(solicitud());
    expect(res).toEqual({ status: 200, body: { email: 'ana@example.com', activas: true } });
    expect(tabla.eq).toHaveBeenCalledWith('wallet_address', duena.publicKey());
  });

  it('guarda el correo de la cuenta que firmó', async () => {
    const res = await post(solicitud({ accion: 'guardar', email: 'nuevo@example.com', activas: true }));
    expect(res.status).toBe(200);
    expect(tabla.upsert).toHaveBeenCalledWith(
      { wallet_address: duena.publicKey(), email: 'nuevo@example.com', notifications_enabled: true },
      { onConflict: 'wallet_address' });
  });

  it('permite darse de baja sin escribir el correo y sin borrarlo', async () => {
    const res = await post(solicitud({ accion: 'guardar', email: '', activas: false }));
    expect(res.status).toBe(200);
    expect(tabla.update).toHaveBeenCalledWith({ notifications_enabled: false });
    expect(tabla.eq).toHaveBeenCalledWith('wallet_address', duena.publicKey());
    expect(tabla.upsert).not.toHaveBeenCalled();
  });

  const hace = (ms) => new Date(Date.now() - ms).toISOString();
  const guardar = { accion: 'guardar', email: 'ana@example.com', activas: true };
  it.each([
    ['firma de otra cuenta', () => solicitud({}, intrusa), 401],
    ['sin firma', () => ({ ...solicitud(), firma: undefined }), 401],
    ['firma de otro largo', () => ({ ...solicitud(), firma: 'AAAA' }), 401],
    ['correo cambiado después de firmar', () => ({ ...solicitud(guardar), email: 'otro@example.com' }), 401],
    ['estado cambiado después de firmar', () => ({ ...solicitud(guardar), activas: false }), 401],
    ['firma de consulta usada para guardar', () => ({ ...solicitud(), ...guardar }), 401],
    ['fecha cambiada después de firmar', () => ({ ...solicitud({ emitido: hace(VIGENCIA_FIRMA_MS * 2) }), emitido: hace(0) }), 401],
    ['firma vencida', () => solicitud({ emitido: hace(VIGENCIA_FIRMA_MS + 1000) }), 401],
    ['fecha futura', () => solicitud({ emitido: hace(-VIGENCIA_FIRMA_MS - 60_000) }), 401],
    ['dirección con checksum inválido', () => ({ ...solicitud(), direccion: `G${'A'.repeat(55)}` }), 401],
    ['dirección con otro formato', () => ({ ...solicitud(), direccion: 'CABC' }), 400],
    ['correo con salto de línea', () => solicitud({ ...guardar, email: 'a@b.co\nx' }), 400],
    ['alta sin correo', () => solicitud({ ...guardar, email: '' }), 400],
    ['acción desconocida', () => ({ ...solicitud(), accion: 'borrar' }), 400],
    ['cuerpo nulo', () => null, 400],
  ])('rechaza: %s', async (_caso, armar, status) => {
    const res = await post(armar());
    expect(res.status).toBe(status);
    expect(JSON.stringify(res.body)).not.toContain('ana@example.com');
    expect(supabase.from).not.toHaveBeenCalled();
  });

  it('no expone los errores de la base de datos', async () => {
    tabla.upsert = vi.fn(async () => ({ error: { message: 'relation user_notifications' } }));
    const res = await post(solicitud(guardar));
    expect(res).toEqual({ status: 500, body: { error: 'Error interno del servidor' } });
  });
});
