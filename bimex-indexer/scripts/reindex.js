#!/usr/bin/env node
/**
 * Bimex Indexer - Re-indexation Script
 * Re-indexes all data from Stellar blockchain starting from START_LEDGER
 * 
 * Usage:
 *   node scripts/reindex.js [--from-ledger N] [--dry-run] [--clear]
 * 
 * Options:
 *   --from-ledger N  Start from specific ledger (overrides START_LEDGER env)
 *   --dry-run        Show what would be indexed without writing to DB
 *   --clear          Clear existing data before re-indexing (DESTRUCTIVE;
 *                   refuses to run if the RPC no longer keeps the indexed events)
 */

import 'dotenv/config';
import { rpc as StellarRpc } from '@stellar/stellar-sdk';
import { processBatch } from '../processor.js';
import { registrarEvento } from '../database.js';
import supabase from '../database.js';

const RPC_URL = process.env.STELLAR_RPC_URL;
const CONTRACT_ID = process.env.CONTRACT_ID;

// Parse command line arguments
const args = process.argv.slice(2);
const options = {
  fromLedger: null,
  dryRun: args.includes('--dry-run'),
  clear: args.includes('--clear'),
};

const fromLedgerIdx = args.indexOf('--from-ledger');
if (fromLedgerIdx !== -1 && args[fromLedgerIdx + 1]) {
  options.fromLedger = parseInt(args[fromLedgerIdx + 1], 10);
}

if (!options.fromLedger) {
  options.fromLedger = parseInt(process.env.START_LEDGER ?? '0', 10);
}

// Statistics
const stats = {
  aportaciones: 0,
  eventos: 0,
  duplicados: 0,
  errors: 0,
  startTime: Date.now(),
};

/**
 * Borra lo que se reconstruye desde los eventos. No toca `proyectos` (nombre,
 * meta y dueño no vienen en los eventos) ni `audit_log`, que es inmutable.
 */
async function clearDatabase() {
  console.log('⚠️  Se borrarán todas las filas de aportaciones y eventos en 3 segundos (Ctrl+C para cancelar)');
  await new Promise(resolve => setTimeout(resolve, 3000));

  const pasos = [
    ['aportaciones', supabase.from('aportaciones').delete().neq('proyecto_id', -1)],
    ['eventos', supabase.from('eventos').delete().neq('id', -1)],
    ['yield_entregado', supabase.from('proyectos').update({ yield_entregado: 0 }).neq('id', -1)],
  ];
  for (const [nombre, consulta] of pasos) {
    const { error } = await consulta;
    if (error) {
      console.error(`❌ No se pudo limpiar ${nombre}: ${error.message}`);
      process.exit(1);
    }
    console.log(`✅ ${nombre}`);
  }
}

async function processEvent(parsed) {
  const { evento, aportacion } = parsed;
  const etiqueta = `${evento.tipo.padEnd(20)} | ledger=${evento.ledger} | tx=${evento.tx_hash?.slice(0, 8)}...`;

  if (options.dryRun) {
    console.log(`[DRY RUN] ${etiqueta}`);
    stats.eventos++;
    if (aportacion) stats.aportaciones++;
    return { eventoNuevo: false };
  }

  const resultado = await registrarEvento(parsed);
  if (resultado.eventoNuevo) {
    stats.eventos++;
    if (aportacion) stats.aportaciones++;
    console.log(`✓ ${etiqueta}`);
  } else {
    stats.duplicados++;
  }
  return resultado;
}

function reindexBatch(soroban, startLedger) {
  return processBatch(startLedger, {
    soroban,
    contractId: CONTRACT_ID,
    registrarEvento: processEvent,
    notificarClientes: () => {},
  });
}

function printSummary() {
  const elapsed = ((Date.now() - stats.startTime) / 1000).toFixed(1);

  console.log('\n' + '='.repeat(60));
  console.log('📈 RE-INDEXATION SUMMARY');
  console.log('='.repeat(60));
  console.log(`⏱️  Total time:     ${elapsed}s`);
  console.log(`📋 Eventos:        ${stats.eventos}`);
  console.log(`💰 Aportaciones:   ${stats.aportaciones}`);
  console.log(`♻️  Ya indexados:   ${stats.duplicados}`);
  console.log(`❌ Errors:         ${stats.errors}`);
  console.log('='.repeat(60));
}

async function main() {
  if (!RPC_URL || !CONTRACT_ID) {
    console.error('❌ Error: STELLAR_RPC_URL and CONTRACT_ID must be set in .env');
    process.exit(1);
  }
  const soroban = new StellarRpc.Server(RPC_URL, { allowHttp: false });
  const { oldestLedger, latestLedger } = await soroban.getHealth();
  const startLedger = options.fromLedger || latestLedger;

  console.log('🚀 Bimex Re-indexer\n');
  console.log(`📡 RPC URL:      ${RPC_URL}`);
  console.log(`📜 Contract ID:  ${CONTRACT_ID}`);
  console.log(`📊 RPC conserva: ${oldestLedger} a ${latestLedger}`);
  console.log(`🎯 Desde ledger: ${startLedger}`);
  console.log(`🔍 Mode:         ${options.dryRun ? 'DRY RUN' : 'LIVE'}\n`);

  if (startLedger > latestLedger) {
    console.log('⚠️  Start ledger is ahead of latest ledger. Nothing to process.');
    return;
  }

  if (startLedger < oldestLedger) {
    console.warn(`⚠️  El RPC ya no conserva los ledgers ${startLedger} a ${oldestLedger - 1}: esos eventos no se pueden recuperar de aquí.`);
  }

  if (options.clear && !options.dryRun) {
    // Borrar solo es seguro si todo lo ya indexado se puede volver a leer.
    const { data, error } = await supabase
      .from('eventos').select('ledger').order('ledger', { ascending: true }).limit(1);
    if (error) throw error;
    const primero = data?.[0]?.ledger;
    if (primero != null && primero < Math.max(startLedger, oldestLedger)) {
      console.error(`❌ --clear cancelado: hay eventos desde el ledger ${primero} y solo se puede releer desde ${Math.max(startLedger, oldestLedger)}. Se perderían datos.`);
      process.exit(1);
    }
    await clearDatabase();
  }

  let cursor = startLedger;
  while (cursor <= latestLedger) {
    const result = await reindexBatch(soroban, cursor);
    if (!result.ok) {
      stats.errors++;
      printSummary();
      console.error(`\n❌ Falló el ledger ${result.retryFromLedger}: ${result.error?.message}. Corrige la causa y continúa con --from-ledger ${result.retryFromLedger}`);
      process.exit(1);
    }
    cursor = result.cursor;
    console.log(`📊 Ledger ${Math.min(cursor, latestLedger)}/${latestLedger}`);
  }

  printSummary();
  console.log(options.dryRun ? '\n💡 Dry run: no se escribió nada.' : '\n✅ Re-indexation completed successfully!');
}

// Handle graceful shutdown
process.on('SIGINT', () => {
  console.log('\n\n⚠️  Interrupted by user');
  printSummary();
  process.exit(0);
});

main().catch(error => {
  console.error('\n❌ Fatal error:', error);
  process.exit(1);
});
