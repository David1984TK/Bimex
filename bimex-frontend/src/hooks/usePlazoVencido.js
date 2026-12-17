import { useEffect, useState } from "react";

// Cada espera se acota a 60 s y se reprograma al expirar (sin setState, así que
// no re-renderiza). Evita el desbordamiento de setTimeout (el retraso es un entero
// de 32 bits con signo: máximo 2^31-1 ms, ~24,8 días) y limita el retraso si el
// equipo se suspende con la pestaña visible.
const MAX_RETRASO_MS = 60_000;

function aSegundos(tsVencimiento) {
  const ts = Number(tsVencimiento ?? 0);
  return Number.isFinite(ts) && ts > 0 ? ts : 0;
}

function calcularVencido(ts) {
  return ts > 0 && Date.now() >= ts * 1000;
}

/**
 * Indica si ya pasó `tsVencimiento` (timestamp Unix en segundos; 0 = sin plazo).
 *
 * En lugar de un tic por segundo mantiene un solo setTimeout hacia el
 * vencimiento (en tramos de hasta 60 s), de modo que el componente solo se
 * vuelve a renderizar cuando el valor cambia. Con la pestaña oculta no deja temporizadores activos y
 * recalcula al volver a ser visible.
 */
export function usePlazoVencido(tsVencimiento) {
  const ts = aSegundos(tsVencimiento);
  const [vencido, setVencido] = useState(() => calcularVencido(ts));
  const [tsPrevio, setTsPrevio] = useState(ts);

  // El proyecto carga de forma asíncrona (ts pasa de 0 al valor real): se
  // recalcula durante el render para no mostrar un frame con el estado viejo.
  if (ts !== tsPrevio) {
    setTsPrevio(ts);
    setVencido(calcularVencido(ts));
  }

  // Si el plazo se cruzó entre el render y el efecto, programar() lo detecta
  // (restante <= 0) y marca vencido sin dejar temporizador.
  useEffect(() => {
    if (ts === 0) return undefined;

    let timer = null;

    function limpiar() {
      clearTimeout(timer);
      timer = null;
    }

    function programar() {
      limpiar();
      const restante = ts * 1000 - Date.now();
      if (restante <= 0) {
        setVencido(true);
        document.removeEventListener("visibilitychange", alCambiarVisibilidad);
        return;
      }
      if (document.hidden) return;
      timer = setTimeout(programar, Math.min(restante, MAX_RETRASO_MS));
    }

    function alCambiarVisibilidad() {
      if (document.hidden) limpiar();
      else programar();
    }

    document.addEventListener("visibilitychange", alCambiarVisibilidad);
    programar();

    return () => {
      limpiar();
      document.removeEventListener("visibilitychange", alCambiarVisibilidad);
    };
  }, [ts]);

  return vencido;
}
