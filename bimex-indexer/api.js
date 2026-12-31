import 'dotenv/config';
import http from 'node:http';
import { Contract, rpc, TransactionBuilder, Networks, Address, Keypair, nativeToScVal } from '@stellar/stellar-sdk';
import supabase from './database.js';
import { agregarCliente, eliminarCliente } from './sse.js';
import {
  acquireSseConnection,
  buildIpRateLimitKey,
  buildWalletRateLimitKey,
  enforceFixedWindowRateLimit,
  getClientIp,
  getRateLimitConfig,
} from './rateLimiter.js';
import { handleIpfsUpload } from './ipfsProxy.js';
import { aplicarSolicitud, validarSolicitud } from './preferenciasNotificacion.js';
import {
  GRANULARIDADES,
  GRANULARIDAD_POR_DEFECTO,
  agregarYieldHistorico,
  esGranularidadValida,
} from './yieldHistorico.js';
import { logger } from './logger.js';
import {
  COLUMNAS_APORTACION_CON_PROYECTO,
  COLUMNAS_APORTACION_IMPACTO,
  COLUMNAS_APORTACION_PUBLICA,
  COLUMNAS_AUDIT_PUBLICO,
  COLUMNAS_EVENTO_IMPACTO,
  COLUMNAS_EVENTO_PUBLICO,
  COLUMNAS_PROYECTO_IMPACTO,
  COLUMNAS_PROYECTO_PUBLICO,
} from './columnas.js';

function buildAllowedOrigins() {
  const envOrigins = process.env.ALLOWED_ORIGINS
    ? process.env.ALLOWED_ORIGINS.split(',').map(s => s.trim()).filter(Boolean)
    : [];
  const defaults = [
    'https://bimex.vercel.app',
    'https://bimex.mx',
    process.env.NODE_ENV === 'development' && 'http://localhost:5173',
  ].filter(Boolean);
  return new Set([...envOrigins, ...defaults]);
}

const ALLOWED_ORIGINS = buildAllowedOrigins();

export function setCorsHeaders(req, res) {
  const origin = req.headers.origin;
  if (ALLOWED_ORIGINS.has(origin)) {
    res.setHeader('Access-Control-Allow-Origin', origin);
    res.setHeader('Vary', 'Origin');
  }
}

const PORT = parseInt(process.env.API_PORT ?? '3002', 10);
const MAX_BODY_BYTES = parseInt(process.env.MAX_BODY_BYTES ?? String(64 * 1024), 10);
// Tope de eventos de yield leídos por request del histórico: la serie se
// construye en memoria, así que acotamos para no castigar la API.
const YIELD_HISTORICO_MAX_EVENTOS = parseInt(process.env.YIELD_HISTORICO_MAX_EVENTOS ?? '5000', 10);

// ─── Paginación Segura ───────────────────────────────────────────────────
export function parseLimitOffset(searchParams, { defaultLimit = 50, maxLimit = 100 } = {}) {
  let limit = defaultLimit;
  let offset = 0;

  if (searchParams.has('limit')) {
    const rawLimit = searchParams.get('limit');
    if (!/^\d+$/.test(rawLimit)) {
      return { error: 'El parámetro "limit" debe ser un número entero positivo' };
    }
    const parsedLimit = parseInt(rawLimit, 10);
    if (!Number.isFinite(parsedLimit) || parsedLimit <= 0) {
      return { error: 'El parámetro "limit" debe ser un número entero positivo' };
    }
    limit = Math.min(parsedLimit, maxLimit);
  }

  if (searchParams.has('offset')) {
    const rawOffset = searchParams.get('offset');
    if (!/^\d+$/.test(rawOffset)) {
      return { error: 'El parámetro "offset" debe ser un número entero no negativo' };
    }
    const parsedOffset = parseInt(rawOffset, 10);
    if (!Number.isFinite(parsedOffset) || parsedOffset < 0) {
      return { error: 'El parámetro "offset" debe ser un número entero no negativo' };
    }
    offset = parsedOffset;
  }

  return { limit, offset };
}

// ─── Validación de parámetros de ruta ────────────────────────────────────

/** Returns true when `val` is a string representation of a positive integer (1, 2, …). */
export function isPositiveInt(val) {
  return /^[1-9]\d*$/.test(val);
}

/**
 * Returns true when `val` looks like a valid Stellar ed25519 public key.
 * A Stellar public address is always 56 characters and starts with 'G'.
 */
export function isStellarAddress(val) {
  return typeof val === 'string' && /^G[A-Z2-7]{55}$/.test(val);
}

// ─── Helpers ─────────────────────────────────────────────────────────────

function setSecurityHeaders(res) {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'no-referrer');
}

function json(req, res, status, data) {
  const body = JSON.stringify(data);
  setCorsHeaders(req, res);
  setSecurityHeaders(res);
  res.writeHead(status, { 'Content-Type': 'application/json' });
  res.end(body);
}

/**
 * Same as json() but adds Cache-Control headers for public, read-only GET
 * responses. Errors and non-200 responses never carry cache headers.
 *
 * Cache-Control: public, max-age=<seconds>, stale-while-revalidate=<2*seconds>
 * Configured via PUBLIC_CACHE_SECONDS (default 15).
 */
const PUBLIC_CACHE_SECONDS = parseInt(process.env.PUBLIC_CACHE_SECONDS ?? '15', 10);
const PUBLIC_STALE_SECONDS = PUBLIC_CACHE_SECONDS * 2;
const CETES_CACHE_TTL_MS = 5 * 60 * 1000;
let cetesRateCache = null;

function jsonCacheable(req, res, status, data) {
  const body = JSON.stringify(data);
  setCorsHeaders(req, res);
  setSecurityHeaders(res);
  res.writeHead(status, {
    'Content-Type': 'application/json',
    'Cache-Control': `public, max-age=${PUBLIC_CACHE_SECONDS}, stale-while-revalidate=${PUBLIC_STALE_SECONDS}`,
  });
  res.end(body);
}

/**
 * Logs full error details server-side (with a context tag) and responds to
 * the client with a safe, generic Spanish message — never exposing table
 * names, query details, or internal RPC URLs.
 *
 * @param {import('node:http').IncomingMessage} req
 * @param {import('node:http').ServerResponse}  res
 * @param {string} contexto  — tag used in the server log, e.g. '[faucet]'
 * @param {unknown} err      — the raw error object
 * @param {string} mensaje   — the safe message sent to the client
 */
function errorInterno(req, res, contexto, err, mensaje) {
  logger.error(contexto, { err });
  return json(req, res, 500, { error: mensaje });
}

function rateLimitExceeded(req, res, result, message) {
  return json(req, res, 429, {
    error: message,
    retry_after: result.retryAfter,
  });
}

export function publicRateLimitedEndpoint(parts) {
  if (parts[0] === 'proyectos') {
    if (!parts[1]) return '/proyectos';
    if (parts[2] === 'aportaciones') return '/proyectos/:id/aportaciones';
    return '/proyectos/:id';
  }
  if (parts[0] === 'backers' && parts[2] === 'aportaciones') return '/backers/:address/aportaciones';
  if (parts[0] === 'eventos' && !parts[1]) return '/eventos';
  if (parts[0] === 'stats' && !parts[1]) return '/stats';
  if (parts[0] === 'yield' && parts[1] === 'historico' && !parts[2]) return '/yield/historico';
  if (parts[0] === 'audit' && !parts[1]) return '/audit';
  if (parts[0] === 'impacto' && !parts[1]) return '/impacto';
  if (parts[0] === 'cetes-rate' && !parts[1]) return '/cetes-rate';
  return null;
}

function csvEscape(val) {
  const str = String(val ?? '');
  const safe = /^[=+\-@\t\r]/.test(str) ? "'" + str : str;
  return '"' + safe.replace(/"/g, '""') + '"';
}

function readBody(req, res) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    let tooLarge = false;

    const abort413 = () => {
      if (tooLarge) return;
      tooLarge = true;
      // 'Connection: close' antes de escribir la respuesta: le avisa al
      // cliente que no debe reusar este socket keep-alive, porque lo vamos
      // a destruir para cortar la subida del resto del body sobredimensionado.
      res.setHeader('Connection', 'close');
      json(req, res, 413, { error: 'Cuerpo demasiado grande' });
      res.once('finish', () => req.destroy());
      reject(Object.assign(new Error('Cuerpo demasiado grande'), { statusCode: 413 }));
    };

    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > MAX_BODY_BYTES) {
        abort413();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (tooLarge) return;
      const raw = Buffer.concat(chunks).toString('utf8');
      try { resolve(JSON.parse(raw)); }
      catch { reject(new Error('Cuerpo inválido: se esperaba JSON')); }
    });
    req.on('error', (err) => {
      if (!tooLarge) reject(err);
    });
  });
}

// ─── Faucet — TESTNET ONLY ───────────────────────────────────────────────

const FAUCET_RPC        = new rpc.Server(process.env.STELLAR_RPC_URL, { allowHttp: false });
const FAUCET_TOKEN_ID   = process.env.TOKEN_MXNE;
const FAUCET_SECRET     = process.env.FAUCET_SECRET;
function getFaucetKeypair(secret) {
  if (!secret) return null;
  try {
    return Keypair.fromSecret(secret);
  } catch (err) {
    logger.warn('[faucet] Invalid FAUCET_SECRET', { err });
    return null;
  }
}
const FAUCET_KEYPAIR    = getFaucetKeypair(FAUCET_SECRET);

async function mintearMXNe(destino, cantidad = BigInt(1_000_000_000)) {
  if (!FAUCET_SECRET || !FAUCET_KEYPAIR) throw new Error('Faucet no configurado (FAUCET_SECRET)');
  if (!FAUCET_TOKEN_ID) throw new Error('Token MXNe no configurado (TOKEN_MXNE)');

  const tokenContrato = new Contract(FAUCET_TOKEN_ID);
  const cuentaInfo    = await FAUCET_RPC.getAccount(FAUCET_KEYPAIR.publicKey());

  const tx = new TransactionBuilder(cuentaInfo, {
    fee: '1000000',
    networkPassphrase: Networks.TESTNET,
  })
    .addOperation(tokenContrato.call('mint', new Address(destino).toScVal(), nativeToScVal(cantidad, { type: 'i128' })))
    .setTimeout(300)
    .build();

  const txPreparada = await FAUCET_RPC.prepareTransaction(tx);
  txPreparada.sign(FAUCET_KEYPAIR);

  const envio = await FAUCET_RPC.sendTransaction(txPreparada);
  if (envio.status === 'ERROR') throw new Error('Faucet tx rechazada por la red');

  let intentos = 0;
  while (intentos < 20) {
    await new Promise(r => setTimeout(r, 2000));
    const estado = await FAUCET_RPC.getTransaction(envio.hash);
    if (estado.status === rpc.Api.GetTransactionStatus.SUCCESS) return estado;
    if (estado.status === rpc.Api.GetTransactionStatus.FAILED)
      throw new Error('Faucet tx falló en la red');
    intentos++;
  }
  throw new Error('Timeout del faucet');
}

// ─── Routes ──────────────────────────────────────────────────────────────

async function route(req, res) {
  const url = new URL(req.url, `http://localhost`);
  const parts = url.pathname.replace(/^\//, '').split('/');
  const rateLimitConfig = getRateLimitConfig();

  // POST /faucet
  if (req.method === 'POST' && parts[0] === 'faucet' && !parts[1]) {
    let body;
    try { body = await readBody(req, res); }
    catch (e) {
      if (e.statusCode === 413) return;
      return json(req, res, 400, { error: e.message });
    }

    const { destino } = body;
    if (!destino) return json(req, res, 400, { error: 'Falta "destino" en el cuerpo' });

    const faucetLimit = await enforceFixedWindowRateLimit(req, res, {
      scope: 'faucet',
      route: '/faucet',
      key: buildWalletRateLimitKey('faucet', destino),
      limit: rateLimitConfig.faucetLimit,
      windowMs: rateLimitConfig.faucetWindowMs,
      honorIpWhitelist: false,
    });
    if (!faucetLimit.allowed) {
      res.setHeader('Retry-After', String(faucetLimit.retryAfter ?? 3600));
      return rateLimitExceeded(req, res, faucetLimit, 'Límite de 3 solicitudes por hora por wallet');
    }

    try {
      await mintearMXNe(destino);
      return json(req, res, 200, { exito: true, cantidad: 100 });
    } catch (e) {
      return errorInterno(req, res, '[faucet]', e, 'Error interno del servidor');
    }
  }

  // POST /ipfs-upload
  if (req.method === 'POST' && parts[0] === 'ipfs-upload' && !parts[1]) {
    const ip = getClientIp(req);
    const ipfsLimit = await enforceFixedWindowRateLimit(req, res, {
      scope: 'ipfs-upload',
      route: '/ipfs-upload',
      key: buildIpRateLimitKey('ipfs-upload', ip),
      limit: parseInt(process.env.IPFS_UPLOAD_LIMIT ?? '10', 10),
      windowMs: 60 * 60 * 1000,
    });
    if (!ipfsLimit.allowed)
      return rateLimitExceeded(req, res, ipfsLimit, 'Demasiadas solicitudes de subida. Intenta de nuevo más tarde.');

    const result = await handleIpfsUpload(req);
    if (result.error) return json(req, res, result.status, { error: result.error });
    return json(req, res, result.status, result.data);
  }

  // POST /notificaciones — requiere la firma de la wallet dueña de la preferencia.
  if (req.method === 'POST' && parts[0] === 'notificaciones' && !parts[1]) {
    const limite = await enforceFixedWindowRateLimit(req, res, {
      scope: 'notificaciones',
      route: '/notificaciones',
      key: buildIpRateLimitKey('notificaciones', getClientIp(req)),
      limit: 20,
      windowMs: 60 * 60 * 1000,
    });
    if (!limite.allowed)
      return rateLimitExceeded(req, res, limite, 'Demasiadas solicitudes. Intenta de nuevo más tarde.');

    let body;
    try { body = await readBody(req, res); }
    catch (e) {
      if (e.statusCode === 413) return;
      return json(req, res, 400, { error: e.message });
    }

    const solicitud = validarSolicitud(body);
    if (solicitud.error) return json(req, res, solicitud.status, { error: solicitud.error });

    try {
      return json(req, res, 200, await aplicarSolicitud(supabase, solicitud.datos));
    } catch (e) {
      return errorInterno(req, res, '[notificaciones]', e, 'Error interno del servidor');
    }
  }

  if (req.method !== 'GET') return json(req, res, 405, { error: 'Method not allowed' });

  const limitedEndpoint = publicRateLimitedEndpoint(parts);
  if (limitedEndpoint) {
    const ip = getClientIp(req);
    const publicLimit = await enforceFixedWindowRateLimit(req, res, {
      scope: 'public-api',
      route: limitedEndpoint,
      key: buildIpRateLimitKey(limitedEndpoint, ip),
      limit: rateLimitConfig.publicLimit,
      windowMs: rateLimitConfig.publicWindowMs,
    });
    if (!publicLimit.allowed)
      return rateLimitExceeded(req, res, publicLimit, 'Demasiadas solicitudes. Intenta de nuevo más tarde.');
  }

  // GET /cetes-rate — Etherfuse credentials stay server-side.
  if (parts[0] === 'cetes-rate' && !parts[1]) {
    const apiKey = process.env.ETHERFUSE_API_KEY;
    if (!apiKey) {
      return json(req, res, 503, { error: 'Tasa CETES temporalmente no disponible' });
    }

    if (cetesRateCache && cetesRateCache.expiresAt > Date.now()) {
      setCorsHeaders(req, res);
      setSecurityHeaders(res);
      res.writeHead(200, {
        'Content-Type': 'application/json',
        'Cache-Control': 'public, max-age=300, stale-while-revalidate=600',
      });
      return res.end(JSON.stringify({ rate: cetesRateCache.rate }));
    }

    try {
      const upstream = await fetch('https://api.sand.etherfuse.com/v1/assets', {
        headers: { Authorization: apiKey },
        signal: AbortSignal.timeout(8000),
      });
      if (!upstream.ok) {
        logger.warn('[cetes-rate] Etherfuse returned a non-success status', { status: upstream.status });
        return json(req, res, 502, { error: 'Tasa CETES temporalmente no disponible' });
      }

      const assets = await upstream.json();
      const cetes = Array.isArray(assets) ? assets.find(asset =>
        asset.symbol?.toUpperCase().includes('CETES') ||
        asset.name?.toUpperCase().includes('CETES') ||
        asset.asset_type?.toLowerCase().includes('cetes')
      ) : null;
      const rate = Number(cetes?.apy ?? cetes?.rate ?? cetes?.annual_yield);
      if (!Number.isFinite(rate) || rate <= 0) {
        logger.warn('[cetes-rate] Etherfuse response did not contain a valid CETES rate');
        return json(req, res, 502, { error: 'Tasa CETES temporalmente no disponible' });
      }

      cetesRateCache = { rate, expiresAt: Date.now() + CETES_CACHE_TTL_MS };
      setCorsHeaders(req, res);
      setSecurityHeaders(res);
      res.writeHead(200, {
        'Content-Type': 'application/json',
        'Cache-Control': 'public, max-age=300, stale-while-revalidate=600',
      });
      return res.end(JSON.stringify({ rate }));
    } catch (err) {
      logger.warn('[cetes-rate] Unable to fetch Etherfuse rate', { err });
      return json(req, res, 502, { error: 'Tasa CETES temporalmente no disponible' });
    }
  }

  // GET /proyectos[?estado=X&limit=N&offset=M]
  if (parts[0] === 'proyectos' && !parts[1]) {
    const limOff = parseLimitOffset(url.searchParams, { defaultLimit: 50, maxLimit: 200 });
    if (limOff.error) return json(req, res, 400, { error: limOff.error });
    const { limit, offset } = limOff;

    let q = supabase.from('proyectos').select(COLUMNAS_PROYECTO_PUBLICO).order('id').range(offset, offset + limit - 1);
    if (url.searchParams.has('estado')) q = q.eq('estado', url.searchParams.get('estado'));
    const { data, error } = await q;
    return error
      ? errorInterno(req, res, '[db-read] GET /proyectos', error, 'Error de base de datos')
      : jsonCacheable(req, res, 200, data);
  }

  // GET /proyectos/:id
  if (parts[0] === 'proyectos' && parts[1] && !parts[2]) {
    if (!isPositiveInt(parts[1])) {
      return json(req, res, 400, { error: 'El parámetro :id debe ser un entero positivo' });
    }
    const { data, error } = await supabase
      .from('proyectos').select(COLUMNAS_PROYECTO_PUBLICO).eq('id', parts[1]).single();
    if (error) {
      if (error.code === 'PGRST116') {
        return json(req, res, 404, { error: 'Proyecto no encontrado' });
      }
      return errorInterno(req, res, '[db-read] GET /proyectos/:id', error, 'Error de base de datos');
    }
    return jsonCacheable(req, res, 200, data);
  }

  // GET /proyectos/:id/aportaciones[?limit=N&offset=M]
  if (parts[0] === 'proyectos' && parts[1] && parts[2] === 'aportaciones') {
    if (!isPositiveInt(parts[1])) {
      return json(req, res, 400, { error: 'El parámetro :id debe ser un entero positivo' });
    }
    const limOff = parseLimitOffset(url.searchParams, { defaultLimit: 50, maxLimit: 200 });
    if (limOff.error) return json(req, res, 400, { error: limOff.error });
    const { limit, offset } = limOff;

    const { data, error } = await supabase
      .from('aportaciones').select(COLUMNAS_APORTACION_PUBLICA).eq('proyecto_id', parts[1]).order('timestamp').range(offset, offset + limit - 1);
    return error
      ? errorInterno(req, res, '[db-read] GET /proyectos/:id/aportaciones', error, 'Error de base de datos')
      : jsonCacheable(req, res, 200, data);
  }

  // GET /backers/:address/aportaciones[?limit=N&offset=M]
  if (parts[0] === 'backers' && parts[1] && parts[2] === 'aportaciones') {
    if (!isStellarAddress(parts[1])) {
      return json(req, res, 400, { error: 'El parámetro :address debe ser una dirección Stellar válida (G…, 56 caracteres)' });
    }
    const limOff = parseLimitOffset(url.searchParams, { defaultLimit: 50, maxLimit: 200 });
    if (limOff.error) return json(req, res, 400, { error: limOff.error });
    const { limit, offset } = limOff;

    const { data, error } = await supabase
      .from('aportaciones').select(COLUMNAS_APORTACION_CON_PROYECTO)
      .eq('contribuidor', parts[1]).order('timestamp').range(offset, offset + limit - 1);
    return error
      ? errorInterno(req, res, '[db-read] GET /backers/:address/aportaciones', error, 'Error de base de datos')
      : jsonCacheable(req, res, 200, data);
  }

  // GET /yield/historico[?granularidad=dia|semana|mes&proyecto_id=N]
  // Serie de tiempo del yield ya indexado (issue #352). Se agrega sobre los
  // eventos persistidos: nunca recalcula yield consultando el contrato.
  if (parts[0] === 'yield' && parts[1] === 'historico' && !parts[2]) {
    const granularidad = url.searchParams.get('granularidad') ?? GRANULARIDAD_POR_DEFECTO;
    if (!esGranularidadValida(granularidad)) {
      return json(req, res, 400, {
        error: `Granularidad inválida. Valores permitidos: ${GRANULARIDADES.join(', ')}`,
      });
    }

    let proyectoId = null;
    const proyectoIdRaw = url.searchParams.get('proyecto_id');
    if (proyectoIdRaw != null && proyectoIdRaw !== '') {
      proyectoId = Number(proyectoIdRaw);
      if (!Number.isInteger(proyectoId) || proyectoId < 0) {
        return json(req, res, 400, { error: 'proyecto_id debe ser un entero no negativo' });
      }
    }

    const { data, error } = await supabase
      .from('eventos')
      .select('tipo,data,timestamp')
      .eq('tipo', 'yield_reclamado')
      .order('timestamp', { ascending: false })
      .limit(YIELD_HISTORICO_MAX_EVENTOS);

    return error
      ? errorInterno(req, res, '[db-read] GET /yield/historico', error, 'Error de base de datos')
      : jsonCacheable(req, res, 200, agregarYieldHistorico(data ?? [], { granularidad, proyectoId }));
  }

  // GET /eventos[?tipo=X&limit=N&offset=M]
  if (parts[0] === 'eventos' && !parts[1]) {
    const limOff = parseLimitOffset(url.searchParams, { defaultLimit: 50, maxLimit: 200 });
    if (limOff.error) return json(req, res, 400, { error: limOff.error });
    const { limit, offset } = limOff;

    let q = supabase.from('eventos').select(COLUMNAS_EVENTO_PUBLICO, { count: 'exact' }).order('ledger', { ascending: false }).range(offset, offset + limit - 1);
    if (url.searchParams.has('tipo')) q = q.eq('tipo', url.searchParams.get('tipo'));
    const { data, count, error } = await q;
    return error
      ? errorInterno(req, res, '[db-read] GET /eventos', error, 'Error de base de datos')
      : jsonCacheable(req, res, 200, { data, count });
  }

  // GET /stats
  if (parts[0] === 'stats' && !parts[1]) {
    try {
      const { data: rpcData, error: rpcError } = await supabase.rpc('obtener_stats_agregadas');
      if (!rpcError && rpcData) {
        const statsObj = typeof rpcData === 'string' ? JSON.parse(rpcData) : rpcData;
        return jsonCacheable(req, res, 200, statsObj);
      }
    } catch {
      // Fallback a reducers en memoria si la función RPC aún no está creada
    }

    const [proyectos, aportaciones] = await Promise.all([
      supabase.from('proyectos').select('estado,total_aportado,total_recaudado,yield_entregado,meta'),
      supabase.from('aportaciones').select('contribuidor'),
    ]);
    if (proyectos.error)
      return errorInterno(req, res, '[db-read] GET /stats', proyectos.error, 'Error de base de datos');

    const ps = proyectos.data ?? [];
    const aports = aportaciones.data ?? [];
    const contribuidoresUnicos = new Set(aports.filter(a => a.contribuidor).map(a => a.contribuidor));
    const stats = {
      total_proyectos:   ps.length,
      activos:           ps.filter(p => ['EtapaInicial','EnProgreso','Liberado'].includes(p.estado)).length,
      // Historical total collected (includes withdrawn contributions).
      total_aportado:    ps.reduce((s, p) => s + Number(p.total_recaudado ?? 0), 0),
      total_yield:       ps.reduce((s, p) => s + Number(p.yield_entregado ?? 0), 0),
      // Active capital, maintained by the aportaciones trigger (#481).
      capital_activo:    ps.reduce((s, p) => s + Number(p.total_aportado ?? 0), 0),
      numero_contribuidores: contribuidoresUnicos.size,
    };
    return jsonCacheable(req, res, 200, stats);
  }

  // GET /audit[?action=X&limit=N&offset=M&format=csv]
  if (parts[0] === 'audit' && !parts[1]) {
    const limOff = parseLimitOffset(url.searchParams, { defaultLimit: 50, maxLimit: 1000 });
    if (limOff.error) return json(req, res, 400, { error: limOff.error });
    const { limit, offset } = limOff;

    let q = supabase.from('audit_log').select(COLUMNAS_AUDIT_PUBLICO, { count: 'exact' }).order('block_time', { ascending: false }).range(offset, offset + limit - 1);
    
    if (url.searchParams.has('action') && url.searchParams.get('action') !== 'Todos') {
      q = q.eq('action', url.searchParams.get('action'));
    }
    if (url.searchParams.has('actor') && url.searchParams.get('actor').trim()) {
      q = q.eq('actor_address', url.searchParams.get('actor').trim());
    }
    if (url.searchParams.has('start_date') && url.searchParams.get('start_date')) {
      q = q.gte('block_time', url.searchParams.get('start_date'));
    }
    if (url.searchParams.has('end_date') && url.searchParams.get('end_date')) {
      q = q.lte('block_time', url.searchParams.get('end_date'));
    }
    
    const { data, count, error } = await q;
    if (error) return errorInterno(req, res, '[db-read] GET /audit', error, 'Error de base de datos');

    if (url.searchParams.get('format') === 'csv') {
      setCorsHeaders(req, res);
      setSecurityHeaders(res);
      res.writeHead(200, {
        'Content-Type': 'text/csv',
        'Content-Disposition': 'attachment; filename="audit_log.csv"',
      });
      res.write('Action,Actor,Target,TxHash,BlockTime,Metadata\n');
      data.forEach(row => {
        res.write([
          csvEscape(row.action),
          csvEscape(row.actor_address),
          csvEscape(row.target),
          csvEscape(row.tx_hash),
          csvEscape(row.block_time),
          csvEscape(JSON.stringify(row.metadata || {})),
        ].join(',') + '\n');
      });
      return res.end();
    }
    return jsonCacheable(req, res, 200, { data, count });
  }

  // GET /impacto — Historical summary for completed projects
  if (parts[0] === 'impacto' && !parts[1]) {
    try {
      const { data: proyectosLiberados, error: proyError } = await supabase
        .from('proyectos')
        .select(COLUMNAS_PROYECTO_IMPACTO)
        .eq('estado', 'Liberado');

      if (proyError)
        return errorInterno(req, res, '[db-read] GET /impacto', proyError, 'Error de base de datos');

      const proyectos = proyectosLiberados ?? [];
      if (proyectos.length === 0) {
        return jsonCacheable(req, res, 200, []);
      }

      const pids = proyectos.map(p => p.id);
      const [aportacionesRes, eventosRes] = await Promise.all([
        supabase.from('aportaciones').select(COLUMNAS_APORTACION_IMPACTO).in('proyecto_id', pids),
        supabase.from('eventos').select(COLUMNAS_EVENTO_IMPACTO)
          .in('tipo', ['nueva_aportacion','retiro_principal','yield_reclamado'])
          .in('proyecto_id', pids)
          .order('ledger', { ascending: true }),
      ]);
      if (aportacionesRes.error)
        return errorInterno(req, res, '[db-read] GET /impacto', aportacionesRes.error, 'Error interno del servidor');
      if (eventosRes.error)
        return errorInterno(req, res, '[db-read] GET /impacto', eventosRes.error, 'Error interno del servidor');

      const aportaciones = aportacionesRes.data ?? [];
      const eventos = eventosRes.data ?? [];

      const aportMap = {};
      for (const a of aportaciones) {
        if (!aportMap[a.proyecto_id]) aportMap[a.proyecto_id] = [];
        aportMap[a.proyecto_id].push(a);
      }

      const eventosMap = {};
      for (const e of eventos) {
        const edata = e.data;
        if (!Array.isArray(edata) || edata.length === 0) continue;
        const pid = Number(edata[0]);
        if (isNaN(pid)) continue;
        if (!eventosMap[pid]) eventosMap[pid] = [];
        eventosMap[pid].push(e);
      }

      const completados = [];
      for (const p of proyectos) {
        const { total_recaudado, ...proyectoPublico } = p;
        const pAportaciones = aportMap[p.id] ?? [];
        const pEventos = eventosMap[p.id] ?? [];

        if (pAportaciones.filter(a => !a.retirado).length > 0) continue;

        // Historical total maintained by the aportaciones trigger (#481).
        const totalContribuido = Number(total_recaudado ?? 0);
        const capitalDevuelto = pAportaciones.filter(a => a.retirado).reduce((s, a) => s + Number(a.monto ?? 0), 0);
        const contribuciones = pEventos.filter(e => e.tipo === 'nueva_aportacion');
        const retiros = pEventos.filter(e => e.tipo === 'retiro_principal');
        const yieldEventos = pEventos.filter(e => e.tipo === 'yield_reclamado');

        completados.push({
          ...proyectoPublico,
          total_contribuido: totalContribuido,
          num_contribuidores: pAportaciones.length,
          capital_devuelto: capitalDevuelto,
          porcentaje_devuelto: totalContribuido > 0 ? Math.round((capitalDevuelto / totalContribuido) * 100) : 0,
          yield_generado: Number(p.yield_entregado ?? 0),
          timeline: {
            creacion: p.created_at ?? null,
            primera_contribucion: contribuciones[0]?.timestamp ?? null,
            ultima_contribucion: contribuciones[contribuciones.length - 1]?.timestamp ?? null,
            primer_retiro: retiros[0]?.timestamp ?? null,
          },
          tx_hashes: {
            contribuciones: contribuciones.map(e => e.tx_hash).filter(Boolean),
            retiros: retiros.map(e => e.tx_hash).filter(Boolean),
            yield: yieldEventos.map(e => e.tx_hash).filter(Boolean),
          },
        });
      }

      return jsonCacheable(req, res, 200, completados);
    } catch (err) {
      return errorInterno(req, res, '[impacto]', err, 'Error interno del servidor');
    }
  }

  // GET /sse — Server-Sent Events stream
  if (parts[0] === 'sse' && !parts[1]) {
    const sseLimit = await acquireSseConnection(req, res, { limit: rateLimitConfig.sseLimit, route: '/sse' });
    if (!sseLimit.allowed)
      return rateLimitExceeded(req, res, sseLimit, 'Demasiadas conexiones SSE simultáneas desde esta IP.');

    setCorsHeaders(req, res);
    setSecurityHeaders(res);
    res.writeHead(200, {
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-cache',
      'Connection': 'keep-alive',
    });
    res.write(':ok\n\n');
    agregarCliente(res, getClientIp(req));
    req.on('close', () => {
      sseLimit.release();
      eliminarCliente(res);
    });
    return;
  }

  json(req, res, 404, { error: 'Not found' });
}

const server = http.createServer(async (req, res) => {
  if (req.method === 'OPTIONS') {
    setCorsHeaders(req, res);
    res.writeHead(204, {
      'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
      'Access-Control-Allow-Headers': 'Content-Type',
    });
    return res.end();
  }
  try {
    await route(req, res);
  } catch (err) {
    errorInterno(req, res, '[unhandled]', err, 'Error interno del servidor');
  }
});

server.on('error', (err) => {
  if (err.code === 'EADDRINUSE' && (process.env.NODE_ENV === 'test' || process.env.VITEST)) {
    return;
  }
  logger.error('[server error]', { err });
});

server.headersTimeout = 30_000;
server.requestTimeout = 60_000;

server.listen(PORT, () => logger.info('Bimex API listening', { port: PORT }));
