// Preferencias de notificación. El navegador no toca la tabla: el indexer las
// lee y guarda solo si la wallet firmó la solicitud.

export function urlNotificaciones() {
  const base = import.meta.env.VITE_INDEXER_URL || import.meta.env.VITE_API_URL;
  return base ? `${base.replace(/\/$/, "")}/notificaciones` : null;
}

/** Las cuentas con passkey (C...) no pueden firmar mensajes SEP-53. */
export function puedeFirmarMensajes(direccion) {
  return /^G[A-Z2-7]{55}$/.test(direccion ?? "");
}

/**
 * Debe producir el mismo texto que `mensajePreferencias` en
 * `bimex-indexer/preferenciasNotificacion.js`, o la firma no será válida.
 */
export function mensajePreferencias({ accion, direccion, email, activas, emitido }) {
  const lineas = accion === "guardar"
    ? [
        "Bimex - Guardar mis notificaciones por correo",
        `Correo: ${email || "-"}`,
        `Notificaciones: ${activas ? "activadas" : "desactivadas"}`,
      ]
    : ["Bimex - Consultar mis notificaciones por correo"];
  return [...lineas, `Cuenta: ${direccion}`, `Fecha: ${emitido}`].join("\n");
}

async function enviar(solicitud) {
  const { signMessageWithWalletKit } = await import("../stellar/walletKit.js");
  const datos = { ...solicitud, emitido: new Date().toISOString() };
  const firma = await signMessageWithWalletKit(mensajePreferencias(datos), datos.direccion);

  const res = await fetch(urlNotificaciones(), {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ ...datos, firma }),
  });
  if (!res.ok) throw new Error(`notificaciones: ${res.status}`);
  return res.json();
}

export function consultarPreferencias(direccion) {
  return enviar({ accion: "consultar", direccion });
}

export function guardarPreferencias({ direccion, email, activas }) {
  return enviar({ accion: "guardar", direccion, email, activas });
}
