import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useLayoutEffect } from "react";
import { act, renderHook } from "@testing-library/react";
import { usePlazoVencido } from "../hooks/usePlazoVencido.js";

const AHORA_MS = Date.UTC(2026, 5, 1, 12, 0, 0);
const AHORA_S = Math.floor(AHORA_MS / 1000);
const MAX_RETRASO_MS = 60_000;

function ponerOculto(oculto) {
  Object.defineProperty(document, "hidden", { configurable: true, get: () => oculto });
  Object.defineProperty(document, "visibilityState", {
    configurable: true,
    get: () => (oculto ? "hidden" : "visible"),
  });
  act(() => {
    document.dispatchEvent(new Event("visibilitychange"));
  });
}

function avanzar(ms) {
  act(() => {
    vi.advanceTimersByTime(ms);
  });
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(AHORA_MS);
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
  delete document.hidden;
  delete document.visibilityState;
});

describe("usePlazoVencido", () => {
  it("sin plazo (0, null, NaN o negativo) devuelve false y no programa temporizadores", () => {
    for (const ts of [0, null, undefined, Number.NaN, -10]) {
      const { result, unmount } = renderHook(() => usePlazoVencido(ts));
      expect(result.current).toBe(false);
      expect(vi.getTimerCount()).toBe(0);
      unmount();
    }
  });

  it("un plazo ya vencido devuelve true sin temporizadores", () => {
    const { result } = renderHook(() => usePlazoVencido(AHORA_S - 1));
    expect(result.current).toBe(true);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("antes del vencimiento devuelve false con un único setTimeout hasta el plazo", () => {
    const espia = vi.spyOn(globalThis, "setTimeout");
    const { result } = renderHook(() => usePlazoVencido(AHORA_S + 60));

    expect(result.current).toBe(false);
    expect(vi.getTimerCount()).toBe(1);
    expect(espia).toHaveBeenCalledTimes(1);
    expect(espia.mock.calls[0][1]).toBe(60_000);
  });

  it("cambia a true al cruzar el vencimiento sin re-renderizar en cada segundo", () => {
    let renders = 0;
    const { result } = renderHook(() => {
      renders += 1;
      return usePlazoVencido(AHORA_S + 60);
    });
    const rendersIniciales = renders;

    avanzar(59_999);
    expect(result.current).toBe(false);
    expect(renders).toBe(rendersIniciales);

    avanzar(1);
    expect(result.current).toBe(true);
    expect(renders).toBe(rendersIniciales + 1);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("con la pestaña oculta no deja temporizadores y recalcula al volver", () => {
    const { result } = renderHook(() => usePlazoVencido(AHORA_S + 60));
    expect(vi.getTimerCount()).toBe(1);

    ponerOculto(true);
    expect(vi.getTimerCount()).toBe(0);

    vi.setSystemTime(AHORA_MS + 120_000);
    expect(result.current).toBe(false);

    ponerOculto(false);
    expect(result.current).toBe(true);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("al volver antes del vencimiento reprograma con el tiempo restante", () => {
    const { result } = renderHook(() => usePlazoVencido(AHORA_S + 60));
    ponerOculto(true);
    vi.setSystemTime(AHORA_MS + 20_000);

    const espia = vi.spyOn(globalThis, "setTimeout");
    ponerOculto(false);
    expect(result.current).toBe(false);
    expect(vi.getTimerCount()).toBe(1);
    expect(espia.mock.calls.at(-1)[1]).toBe(40_000);

    avanzar(40_000);
    expect(result.current).toBe(true);
  });

  it("montado con la pestaña oculta no programa nada hasta hacerse visible", () => {
    ponerOculto(true);
    const { result } = renderHook(() => usePlazoVencido(AHORA_S + 60));
    expect(result.current).toBe(false);
    expect(vi.getTimerCount()).toBe(0);

    ponerOculto(false);
    expect(vi.getTimerCount()).toBe(1);
  });

  it("acota cada espera a 60 s y se reprograma sin re-renderizar hasta el plazo", () => {
    const espia = vi.spyOn(globalThis, "setTimeout");
    let renders = 0;
    const { result } = renderHook(() => {
      renders += 1;
      return usePlazoVencido(AHORA_S + 10 * 60);
    });
    const rendersIniciales = renders;
    expect(espia.mock.calls[0][1]).toBe(MAX_RETRASO_MS);

    avanzar(9 * 60_000);
    expect(result.current).toBe(false);
    expect(renders).toBe(rendersIniciales);
    expect(vi.getTimerCount()).toBe(1);

    avanzar(60_000);
    expect(result.current).toBe(true);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("en plazos lejanos (> 2^31-1 ms) no dispara de inmediato", () => {
    const espia = vi.spyOn(globalThis, "setTimeout");
    const { result } = renderHook(() => usePlazoVencido(AHORA_S + 40 * 86_400));

    expect(espia.mock.calls[0][1]).toBe(MAX_RETRASO_MS);
    avanzar(MAX_RETRASO_MS);
    expect(result.current).toBe(false);
    expect(vi.getTimerCount()).toBe(1);
  });

  it("marca vencido si el plazo se cruza entre el render y el efecto", () => {
    const { result } = renderHook(() => {
      useLayoutEffect(() => {
        vi.setSystemTime(AHORA_MS + 1_000);
      }, []);
      return usePlazoVencido(AHORA_S + 1);
    });

    expect(result.current).toBe(true);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("recalcula cuando cambia el plazo (carga asíncrona del proyecto)", () => {
    const { result, rerender } = renderHook(({ ts }) => usePlazoVencido(ts), {
      initialProps: { ts: 0 },
    });
    expect(result.current).toBe(false);

    rerender({ ts: AHORA_S + 60 });
    expect(result.current).toBe(false);
    expect(vi.getTimerCount()).toBe(1);

    rerender({ ts: AHORA_S - 60 });
    expect(result.current).toBe(true);
    expect(vi.getTimerCount()).toBe(0);

    rerender({ ts: AHORA_S + 120 });
    expect(result.current).toBe(false);
    expect(vi.getTimerCount()).toBe(1);
  });

  it("al desmontar limpia el temporizador y el listener de visibilidad", () => {
    const espia = vi.spyOn(document, "removeEventListener");
    const { unmount } = renderHook(() => usePlazoVencido(AHORA_S + 60));

    unmount();
    expect(vi.getTimerCount()).toBe(0);
    expect(espia).toHaveBeenCalledWith("visibilitychange", expect.any(Function));
  });
});
