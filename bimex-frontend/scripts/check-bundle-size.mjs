#!/usr/bin/env node
// Presupuesto de tamaño del bundle (#486). Corre después de `npm run build`.
//
// - "JS inicial" = el <script type="module"> de dist/index.html, sus
//   <link rel="modulepreload"> y todo lo que esos chunks importan de forma
//   estática. No incluye imports dinámicos (p. ej. `contrato`, que la landing
//   pide al montar) ni el precache del service worker.
// - Los chunks con nombre fijo (entry, vendors) tienen un tope propio; el hash
//   del nombre de archivo se ignora al compararlos.
// - Algunos chunks no deben estar en la carga inicial (p. ej. stellar-vendor).
//
// Los topes están en KiB (1 KiB = 1024 B) de gzip con zlib nivel 9; raw y
// brotli se imprimen como referencia. Uso:
//   node scripts/check-bundle-size.mjs [--dist dist] [--budget bundle-budget.json]
import { appendFileSync, existsSync, readFileSync, readdirSync } from 'node:fs';
import { basename, dirname, join, posix, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { brotliCompressSync, gzipSync } from 'node:zlib';

const raiz = resolve(dirname(fileURLToPath(import.meta.url)), '..');

function leerArg(nombre, porDefecto) {
  const i = process.argv.indexOf(nombre);
  return i !== -1 && process.argv[i + 1] ? process.argv[i + 1] : porDefecto;
}

const distDir = resolve(raiz, leerArg('--dist', 'dist'));
const budgetPath = resolve(raiz, leerArg('--budget', 'bundle-budget.json'));

if (!existsSync(join(distDir, 'index.html'))) {
  console.error(`No existe ${join(distDir, 'index.html')}. Corre \`npm run build\` primero.`);
  process.exit(1);
}

const budget = JSON.parse(readFileSync(budgetPath, 'utf8'));
const topesInvalidos = [
  ['initial.maxGzipKiB', budget.initial?.maxGzipKiB],
  ...Object.entries(budget.chunks ?? {}).map(([nombre, v]) => [`chunks.${nombre}`, v]),
].filter(([, v]) => !Number.isFinite(v) || v <= 0);
if (topesInvalidos.length) {
  console.error(`${budgetPath}: topes inválidos (deben ser números > 0): ${topesInvalidos.map(([k]) => k).join(', ')}`);
  process.exit(1);
}
const html = readFileSync(join(distDir, 'index.html'), 'utf8');

// ─── Tamaños ───
function medir(rel) {
  const buf = readFileSync(join(distDir, rel));
  return {
    raw: buf.length,
    gzip: gzipSync(buf, { level: 9 }).length,
    brotli: brotliCompressSync(buf).length,
  };
}

// "assets/react-vendor-D79jTwyK.js" -> "react-vendor" (Vite usa hashes de 8 caracteres)
function nombreChunk(rel) {
  return posix.basename(rel).replace(/-[\w-]{8}\.js$/, '');
}

// ─── JS inicial: entry + modulepreload + imports estáticos transitivos ───
const iniciales = new Set();
const pendientes = [];
// Atributos leídos por separado: el orden dentro de la etiqueta no importa.
const atributo = (tag, nombre) => tag.match(new RegExp(`\\s${nombre}\\s*=\\s*["']([^"']*)["']`, 'i'))?.[1];
let entradas = 0;
for (const [tag, tipo] of html.matchAll(/<(script|link)\b[^>]*>/gi)) {
  const esEntrada = tipo.toLowerCase() === 'script' && atributo(tag, 'type') === 'module';
  const esPreload = tipo.toLowerCase() === 'link' && atributo(tag, 'rel') === 'modulepreload';
  const url = esEntrada ? atributo(tag, 'src') : esPreload ? atributo(tag, 'href') : undefined;
  if (!url || /^(https?:)?\/\//.test(url) || !url.endsWith('.js')) continue;
  if (esEntrada) entradas++;
  const rel = url.replace(/^\//, '');
  if (!iniciales.has(rel)) { iniciales.add(rel); pendientes.push(rel); }
}
if (entradas === 0) {
  console.error('No se encontró ningún <script type="module" src> local en dist/index.html.');
  process.exit(1);
}
// `import{a as b}from"./x.js"`, `import"./x.js"`, `export{a}from"./x.js"`.
// Los import() dinámicos llevan paréntesis y no coinciden: son carga diferida.
const patronImport = /(?:^|[;}\s])(?:import|export)\s*(?:[\w$*{},\s]+?\s*from\s*)?["'](\.\.?\/[^"']+\.js)["']/g;
while (pendientes.length) {
  const rel = pendientes.pop();
  const codigo = readFileSync(join(distDir, rel), 'utf8');
  for (const [, spec] of codigo.matchAll(patronImport)) {
    const destino = posix.normalize(posix.join(posix.dirname(rel), spec));
    if (existsSync(join(distDir, destino)) && !iniciales.has(destino)) {
      iniciales.add(destino);
      pendientes.push(destino);
    }
  }
}

// ─── Evaluación ───
const kib = (n) => `${(n / 1024).toFixed(1)} KiB`;
const errores = [];
const filas = [];

const total = { raw: 0, gzip: 0, brotli: 0 };
for (const rel of [...iniciales].sort()) {
  const s = medir(rel);
  total.raw += s.raw; total.gzip += s.gzip; total.brotli += s.brotli;
  filas.push({ archivo: rel, inicial: true, ...s });
}

const maxInicial = budget.initial.maxGzipKiB * 1024;
if (total.gzip > maxInicial) {
  errores.push(`JS inicial de "/" pesa ${kib(total.gzip)} gzip; presupuesto ${kib(maxInicial)}.`);
}

const assets = readdirSync(join(distDir, 'assets')).filter((f) => f.endsWith('.js'));

for (const nombre of budget.forbiddenInitial ?? []) {
  if (!assets.some((f) => nombreChunk(f) === nombre)) {
    errores.push(`No se encontró el chunk prohibido "${nombre}" en dist/assets: el guard no vigila nada (¿cambió su nombre?).`);
  }
}
for (const rel of iniciales) {
  if ((budget.forbiddenInitial ?? []).includes(nombreChunk(rel))) {
    errores.push(`"${nombreChunk(rel)}" no debe estar en la carga inicial de "/" (está en ${rel}).`);
  }
}
for (const [nombre, maxKiB] of Object.entries(budget.chunks ?? {})) {
  const archivos = assets.filter((f) => nombreChunk(f) === nombre);
  if (archivos.length === 0) {
    errores.push(`No se encontró el chunk "${nombre}" en dist/assets (¿cambió manualChunks?).`);
    continue;
  }
  for (const f of archivos) {
    const rel = `assets/${f}`;
    const s = medir(rel);
    if (!iniciales.has(rel)) filas.push({ archivo: rel, inicial: false, ...s });
    if (s.gzip > maxKiB * 1024) {
      errores.push(`Chunk "${nombre}" pesa ${kib(s.gzip)} gzip; presupuesto ${kib(maxKiB * 1024)}.`);
    }
  }
}

// ─── Reporte ───
const lineas = [
  '| Archivo | Carga inicial de `/` | raw | gzip | brotli |',
  '|---|---|---:|---:|---:|',
  ...filas.map((f) => `| ${f.archivo} | ${f.inicial ? 'sí' : 'diferida'} | ${kib(f.raw)} | ${kib(f.gzip)} | ${kib(f.brotli)} |`),
  `| **JS inicial** | | **${kib(total.raw)}** | **${kib(total.gzip)}** / ${kib(maxInicial)} | **${kib(total.brotli)}** |`,
];
console.log(lineas.join('\n'));

if (process.env.GITHUB_STEP_SUMMARY) {
  const estado = errores.length ? '❌ excedido' : '✅ dentro del presupuesto';
  appendFileSync(
    process.env.GITHUB_STEP_SUMMARY,
    `### Presupuesto de bundle — ${estado}\n\n${lineas.join('\n')}\n\n${errores.map((e) => `- ${e}`).join('\n')}\n`,
  );
}

if (errores.length) {
  console.error('\nPresupuesto de bundle excedido:');
  for (const e of errores) console.error(`  ✗ ${e}`);
  console.error(`\nSi el aumento es intencional, ajusta ${basename(budgetPath)} en el mismo PR y justifícalo.`);
  process.exit(1);
}
console.log(`\nPresupuesto de bundle OK (JS inicial ${kib(total.gzip)} de ${kib(maxInicial)} gzip).`);
