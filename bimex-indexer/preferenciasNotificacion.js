import { Keypair } from '@stellar/stellar-sdk';

/** Una firma solo sirve durante este lapso, para limitar su reutilización. */
export const VIGENCIA_FIRMA_MS = 5 * 60 * 1000;

const EMAIL_MAX = 254;
const EMAIL_RE = /^[^\s@<>"]+@[^\s@<>"]+\.[^\s@<>"]+$/;

/**
 * Texto que firma la wallet. El servidor lo reconstruye con los datos recibidos,
 * así que cambiar cualquiera de ellos invalida la firma. El frontend arma el
 * mismo texto en `bimex-frontend/src/utils/notificaciones.js`: si cambia uno,
 * debe cambiar el otro.
 */
export function mensajePreferencias({ accion, direccion, email, activas, emitido }) {
  const lineas = accion === 'guardar'
    ? [
        'Bimex - Guardar mis notificaciones por correo',
        `Correo: ${email || '-'}`,
        `Notificaciones: ${activas ? 'activadas' : 'desactivadas'}`,
      ]
    : ['Bimex - Consultar mis notificaciones por correo'];
  return [...lineas, `Cuenta: ${direccion}`, `Fecha: ${emitido}`].join('\n');
}

function firmaValida(direccion, mensaje, firma) {
  try {
    const bytes = Buffer.from(firma, 'base64');
    return bytes.length === 64 && Keypair.fromPublicKey(direccion).verifyMessage(mensaje, bytes);
  } catch {
    return false; // dirección con checksum inválido
  }
}

/**
 * Valida la forma de la solicitud y que la firmó la wallet indicada.
 * @returns {{ datos: object } | { status: number, error: string }}
 */
export function validarSolicitud(body, ahora = Date.now()) {
  const { accion, direccion, email = '', activas, emitido, firma } = body ?? {};

  if (accion !== 'consultar' && accion !== 'guardar') {
    return { status: 400, error: 'Acción inválida' };
  }
  if (typeof direccion !== 'string' || !/^G[A-Z2-7]{55}$/.test(direccion)) {
    return { status: 400, error: 'Dirección Stellar inválida' };
  }
  if (accion === 'guardar') {
    if (typeof activas !== 'boolean') return { status: 400, error: 'Falta "activas"' };
    if (typeof email !== 'string') return { status: 400, error: 'Correo inválido' };
    // Para darse de baja no hace falta volver a escribir el correo.
    if ((activas || email) && (email.length > EMAIL_MAX || !EMAIL_RE.test(email))) {
      return { status: 400, error: 'Correo inválido' };
    }
  }

  const fecha = typeof emitido === 'string' ? new Date(emitido) : null;
  if (!fecha || Number.isNaN(fecha.getTime()) || fecha.toISOString() !== emitido) {
    return { status: 400, error: 'Fecha inválida' };
  }
  if (Math.abs(ahora - fecha.getTime()) > VIGENCIA_FIRMA_MS) {
    return { status: 401, error: 'La firma expiró. Revisa la hora de tu dispositivo e intenta de nuevo.' };
  }

  const datos = { accion, direccion, email, activas, emitido };
  if (typeof firma !== 'string' || !firmaValida(direccion, mensajePreferencias(datos), firma)) {
    return { status: 401, error: 'La firma no corresponde a esta cuenta' };
  }
  return { datos };
}

/** Ejecuta una solicitud ya validada. Requiere la clave service_role. */
export async function aplicarSolicitud(supabase, { accion, direccion, email, activas }) {
  const tabla = supabase.from('user_notifications');

  if (accion === 'consultar') {
    const { data, error } = await tabla
      .select('email, notifications_enabled')
      .eq('wallet_address', direccion)
      .maybeSingle();
    if (error) throw error;
    return { email: data?.email ?? '', activas: data?.notifications_enabled ?? false };
  }

  const { error } = email
    ? await tabla.upsert(
        { wallet_address: direccion, email, notifications_enabled: activas },
        { onConflict: 'wallet_address' },
      )
    : await tabla.update({ notifications_enabled: activas }).eq('wallet_address', direccion);
  if (error) throw error;
  return { exito: true };
}
