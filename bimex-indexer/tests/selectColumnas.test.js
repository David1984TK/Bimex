import { describe, it, expect } from 'vitest';
import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import * as columnas from '../columnas.js';

// ─── Guardas de #484: nada de select('*') en el indexer ─────────────────────
const RAIZ = join(dirname(fileURLToPath(import.meta.url)), '..');

// Cualquier `*` dentro del literal de select ('*', 'id,*', 'rel(*)', con
// comillas simples, dobles o template) y select() sin argumentos (supabase-js
// lo trata como '*'), aun con espacios o saltos de línea.
const SELECT_TODAS = /\.select\s*\(\s*(?:(['"`])[^'"`]*\*|\))/g;

function buscarSelectTodas(codigo) {
  return [...codigo.matchAll(SELECT_TODAS)].map(
    (m) => codigo.slice(0, m.index).split('\n').length,
  );
}

function archivosJs(dir) {
  return readdirSync(dir)
    .filter((f) => f.endsWith('.js'))
    .map((f) => join(dir, f));
}

describe('select con columnas explícitas (#484)', () => {
  it('el detector reconoce las variantes de select de todas las columnas', () => {
    for (const malo of [
      ".select('*')",
      '.select("*")',
      '.select(`*`)',
      ".select('*', { count: 'exact' })",
      ".select('*, proyectos(nombre,estado)')",
      ".select(\n  '*'\n)",
      '.select()',
      ".select ('*')",
      ".select('id,*')",
      ".select('contribuidor,proyectos(*)')",
    ]) {
      expect(buscarSelectTodas(malo), malo).toHaveLength(1);
    }
    for (const bueno of [
      ".select('id,nombre')",
      '.select(COLUMNAS_PROYECTO_PUBLICO)',
      ".select('id', { count: 'exact', head: true })",
      '.select(`\n    yield_calculado,\n    proyectos ( nombre )\n  `)',
    ]) {
      expect(buscarSelectTodas(bueno), bueno).toHaveLength(0);
    }
  });

  it('no queda ningún select de todas las columnas en bimex-indexer/*.js ni jobs/', () => {
    const hallazgos = [...archivosJs(RAIZ), ...archivosJs(join(RAIZ, 'jobs'))].flatMap((archivo) =>
      buscarSelectTodas(readFileSync(archivo, 'utf8')).map(
        (linea) => `${archivo.slice(RAIZ.length + 1)}:${linea}`,
      ),
    );
    expect(hallazgos).toEqual([]);
  });

  it('cada constante de columnas.js solo nombra columnas que existen en las migraciones', () => {
    const migracionesDir = join(RAIZ, '..', 'supabase', 'migrations');
    const esquema = readdirSync(migracionesDir)
      .filter((f) => f.endsWith('.sql'))
      .sort()
      .map((f) => readFileSync(join(migracionesDir, f), 'utf8'))
      .join('\n');
    const columnasDe = (tabla) => {
      const bloque = esquema.match(
        new RegExp(`create table if not exists ${tabla} \\(([\\s\\S]*?)\\n\\)`),
      );
      expect(bloque, `tabla ${tabla} en migraciones`).not.toBeNull();
      const base = bloque[1]
        .split('\n')
        .map((l) => l.trim().split(/\s+/)[0])
        .filter((c) => c && !['primary', 'unique', 'constraint', '--'].includes(c));
      const agregadas = [...esquema.matchAll(
        new RegExp(`alter table ${tabla}\\s+add column if not exists (\\w+)`, 'gi'),
      )].map((m) => m[1]);
      return [...base, ...agregadas];
    };
    const tablaPorConstante = {
      PROYECTO: 'proyectos',
      APORTACION: 'aportaciones',
      EVENTO: 'eventos',
      AUDIT: 'audit_log',
    };

    const constantes = Object.entries(columnas);
    expect(constantes.length).toBeGreaterThan(0);
    for (const [nombre, valor] of constantes) {
      expect(valor, nombre).not.toMatch(/\*|\s/);
      const tabla = tablaPorConstante[nombre.split('_')[1]];
      expect(tabla, `tabla para ${nombre}`).toBeDefined();

      // Embebidos tipo `proyectos(nombre,estado)` se validan contra su tabla.
      const embebidos = [...valor.matchAll(/(\w+)\(([^)]*)\)/g)];
      for (const [, rel, cols] of embebidos) {
        for (const col of cols.split(',')) {
          expect(columnasDe(rel), `${nombre}: ${rel}.${col}`).toContain(col);
        }
      }
      for (const col of valor.replace(/\w+\([^)]*\)/g, '').split(',').filter(Boolean)) {
        expect(columnasDe(tabla), `${nombre}: ${tabla}.${col}`).toContain(col);
      }
    }
  });
});
