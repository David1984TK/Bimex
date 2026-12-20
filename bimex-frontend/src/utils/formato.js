import i18n from '../i18n';

export function formatearMXNe(stroops) {
  const b = typeof stroops === "bigint" ? stroops : BigInt(stroops ?? 0);
  const valor = Number(b / BigInt(10_000_000)) + Number(b % BigInt(10_000_000)) / 10_000_000;
  return new Intl.NumberFormat(i18n.language, {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  }).format(valor);
}

export function formatearFecha(timestamp) {
  return new Intl.DateTimeFormat(i18n.language, {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
  }).format(new Date(timestamp * 1000));
}

export function formatearPorcentaje(valor) {
  return new Intl.NumberFormat(i18n.language, {
    style: 'percent',
    minimumFractionDigits: 2,
  }).format(valor / 100);
}

export function formatearNumero(numero) {
  return new Intl.NumberFormat(i18n.language, {
    minimumFractionDigits: 0,
    maximumFractionDigits: 0,
  }).format(numero);
}

export function formatearNumeroConDecimales(numero, decimales = 2) {
  return new Intl.NumberFormat(i18n.language, {
    minimumFractionDigits: decimales,
    maximumFractionDigits: decimales,
  }).format(numero);
}

export function escaparCSV(valor) {
  const texto = String(valor ?? "");
  const sanitizado = /^\s*[=+\-@]/.test(texto) ? `'${texto}` : texto;
  return `"${sanitizado.replace(/"/g, '""')}"`;
}

export function construirCSV(encabezado, filas) {
  return [encabezado, ...filas].map((fila) => fila.join(",")).join("\n");
}

/**
 * Exporta a CSV las aportaciones de un proyecto (GET /proyectos/:id/aportaciones)
 * y dispara la descarga en el navegador. Compartida entre Transparencia.jsx y
 * DetalleProyecto.jsx para que ambas vistas generen el mismo formato/columnas.
 */
export async function exportarAportacionesProyectoCSV(apiUrl, proyectoId, nombreProyecto) {
  const res = await fetch(`${apiUrl}/proyectos/${proyectoId}/aportaciones`);
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const aportaciones = await res.json();

  const encabezado = [
    i18n.t("transp.colProject"),
    i18n.t("transp.colContributor"),
    i18n.t("transp.colAmount"),
    i18n.t("transp.colRetired"),
    i18n.t("transp.colWhen"),
  ];
  const filas = aportaciones.map((r) => [
    escaparCSV(nombreProyecto ?? `#${proyectoId}`),
    escaparCSV(r.contribuidor ?? ""),
    escaparCSV((Number(r.monto ?? 0) / 10_000_000).toFixed(2)),
    escaparCSV(r.retirado ? i18n.t("transp.yes") : i18n.t("transp.no")),
    escaparCSV(r.timestamp ? new Date(r.timestamp).toLocaleString() : ""),
  ]);

  const csv = construirCSV(encabezado, filas);
  const blob = new Blob(["\uFEFF" + csv], { type: "text/csv;charset=utf-8;" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = `bimex-aportaciones-${proyectoId}-${new Date().toISOString().slice(0, 10)}.csv`;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  setTimeout(() => URL.revokeObjectURL(url), 100);
}
