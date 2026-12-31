import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  consultarPreferencias,
  guardarPreferencias,
  mensajePreferencias,
  puedeFirmarMensajes,
  urlNotificaciones,
} from "../utils/notificaciones.js";
import { signMessageWithWalletKit } from "../stellar/walletKit.js";

vi.mock("../stellar/walletKit.js", () => ({ signMessageWithWalletKit: vi.fn() }));

const DIRECCION = `G${"A".repeat(55)}`;

describe("preferencias de notificación", () => {
  beforeEach(() => {
    vi.stubEnv("VITE_INDEXER_URL", "/api/");
    vi.stubGlobal("fetch", vi.fn(async () => ({ ok: true, json: async () => ({ exito: true }) })));
    vi.mocked(signMessageWithWalletKit).mockReset().mockResolvedValue("ZmlybWE=");
  });
  afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); });

  // Mismo texto que en bimex-indexer/tests/preferenciasNotificacion.test.js.
  it("arma el texto acordado con el indexer", () => {
    const base = { direccion: "GABC", emitido: "2026-12-22T00:00:00.000Z" };
    expect(mensajePreferencias({ ...base, accion: "consultar" })).toBe(
      "Bimex - Consultar mis notificaciones por correo\nCuenta: GABC\nFecha: 2026-12-22T00:00:00.000Z");
    expect(mensajePreferencias({ ...base, accion: "guardar", email: "ana@example.com", activas: true })).toBe(
      "Bimex - Guardar mis notificaciones por correo\nCorreo: ana@example.com\nNotificaciones: activadas\nCuenta: GABC\nFecha: 2026-12-22T00:00:00.000Z");
    expect(mensajePreferencias({ ...base, accion: "guardar", email: "", activas: false })).toContain("Correo: -\nNotificaciones: desactivadas");
  });

  it("envía exactamente los datos que firmó la wallet", async () => {
    await guardarPreferencias({ direccion: DIRECCION, email: "ana@example.com", activas: true });
    const [url, opciones] = fetch.mock.calls[0];
    const { firma, ...datos } = JSON.parse(opciones.body);
    expect(url).toBe("/api/notificaciones");
    expect(firma).toBe("ZmlybWE=");
    expect(signMessageWithWalletKit).toHaveBeenCalledWith(mensajePreferencias(datos), DIRECCION);
  });

  it("no envía nada si la persona rechaza la firma", async () => {
    vi.mocked(signMessageWithWalletKit).mockRejectedValue(new Error("rechazada"));
    await expect(consultarPreferencias(DIRECCION)).rejects.toThrow("rechazada");
    expect(fetch).not.toHaveBeenCalled();
  });

  it("falla si el indexer rechaza la solicitud", async () => {
    fetch.mockResolvedValue({ ok: false, status: 401 });
    await expect(consultarPreferencias(DIRECCION)).rejects.toThrow("401");
  });

  it("reconoce qué cuentas pueden firmar y si hay indexer", () => {
    expect(puedeFirmarMensajes(DIRECCION)).toBe(true);
    expect(puedeFirmarMensajes(`C${"A".repeat(55)}`)).toBe(false);
    vi.stubEnv("VITE_INDEXER_URL", "");
    vi.stubEnv("VITE_API_URL", "");
    expect(urlNotificaciones()).toBeNull();
  });
});
