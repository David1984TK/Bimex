# Bimex API

Base URL: configure with `VITE_INDEXER_URL` for the frontend and `API_PORT` for the Node indexer API.

## Public endpoints

| Method | Endpoint | Description |
| --- | --- | --- |
| `GET` | `/proyectos` | Lists indexed projects. Optional query: `estado`, `limit` (max 200, def 50), `offset`. |
| `GET` | `/proyectos/:id` | Returns one indexed project. `:id` must be a positive integer; returns `400` otherwise. |
| `GET` | `/proyectos/:id/aportaciones` | Lists contributions for a project. `:id` must be a positive integer; returns `400` otherwise. Optional query: `limit` (max 200, def 50), `offset`. |
| `GET` | `/backers/:address/aportaciones` | Lists every contribution made by a backer address, with project `nombre` and `estado`. `:address` must be a valid Stellar public key (`G…`, 56 chars); returns `400` otherwise. Optional query: `limit` (max 200, def 50), `offset`. |
| `GET` | `/eventos` | Lists indexed contract events. Optional query: `tipo`, `limit` (max 200, def 50), `offset`. |
| `GET` | `/stats` | Returns aggregate platform statistics (O(1) SQL aggregation with server caching). |
| `GET` | `/yield/historico` | Time series of the already-indexed yield. Optional query: `granularidad` (`dia`\|`semana`\|`mes`) and `proyecto_id`. |
| `GET` | `/audit` | Paginated admin audit log. Optional query: `action`, `actor`, `start_date`, `end_date`, `limit` (max 1000, def 50), `offset`, `format=csv`. |
| `GET` | `/impacto` | Historical summary of completed (`Liberado`) projects, including timeline and transaction hashes. Aportaciones and eventos are filtered by the Liberado project IDs and read with explicit columns. Any sub-query failure returns `500`. Cached with `Cache-Control`. |
| `GET` | `/cetes-rate` | Returns current CETES APY from server-side proxy with fallback and caching. |
| `GET` | `/sse` | Server-Sent Events stream for project/event updates. |
| `POST` | `/faucet` | Testnet-only MXNe faucet. Body: `{ "destino": "<stellar-address>" }`. Atomic rate limiting (3/hr per wallet). |
| `POST` | `/ipfs-upload` | Uploads a file to IPFS via Pinata (server-side proxy). Body: `{ "filename": "...", "mimeType": "...", "base64": "<base64>" }`. |
| `POST` | `/notificaciones` | Reads or saves a wallet's email preferences. Requires a wallet signature. |

### Response fields

The indexer never uses `select('*')`: every query asks Supabase for explicit columns, and the reusable lists for the endpoints below live in `bimex-indexer/columnas.js`. A new table column does not reach responses until it is added to a list. A test in `bimex-indexer/tests/selectColumnas.test.js` fails if `select('*')` comes back.

| Endpoint | Fields per row |
| --- | --- |
| `/proyectos`, `/proyectos/:id` | `id`, `dueno`, `nombre`, `meta`, `total_aportado`, `yield_entregado`, `estado`, `motivo_rechazo`, `created_at` |
| `/proyectos/:id/aportaciones` | `proyecto_id`, `contribuidor`, `monto`, `retirado`, `timestamp` |
| `/backers/:address/aportaciones` | Same as above, plus `proyectos: { nombre, estado }` |
| `/eventos` | `{ data, count }`; each row: `id`, `tipo`, `fn_name`, `data`, `ledger`, `tx_hash`, `timestamp` |
| `/audit` | `{ data, count }`; each row: `id`, `action`, `actor_address`, `target`, `metadata`, `tx_hash`, `block_time`. With `format=csv`: columns `Action,Actor,Target,TxHash,BlockTime,Metadata` |
| `/impacto` | `id`, `nombre`, `meta`, `estado`, `yield_entregado`, `created_at`, plus the computed `total_contribuido`, `num_contribuidores`, `capital_devuelto`, `porcentaje_devuelto`, `yield_generado`, `timeline`, `tx_hashes` |

The following fields are omitted from these responses: `contract_id` in `/eventos`, `recorded_at` in `/audit`, and `dueno`, `total_aportado` and `motivo_rechazo` in `/impacto`.

### Field semantics: project totals

- `proyectos.total_aportado` is the **active capital** of a project: the sum of `aportaciones.monto` for rows where `retirado` is false. It matches the contract's `total_aportado` and is the value exposed by `/proyectos` and `/proyectos/:id`. A PostgreSQL trigger on `aportaciones` (`supabase/migrations/20261221000300_total_aportado_trigger.sql`) maintains it after inserts, upserts (same `proyecto_id, contribuidor` row), withdrawals (`retirado = true`), reactivations, deletes, and project moves. Funding-milestone notifications read this column directly from `proyectos` in one query, without scanning `aportaciones`.
- `proyectos.total_recaudado` is the **historical total collected**: the sum of all `aportaciones.monto`, including rows with `retirado = true`. Withdrawals do not decrease it. `/impacto` uses it for `total_contribuido` and `/stats` uses it for `total_aportado`.
- In `GET /stats`, `total_aportado` is the platform historical total collected and `capital_activo` is the sum of active capital across projects. Both come from the trigger-maintained columns in `proyectos`.

## Authentication

Every endpoint is public except `POST /notificaciones`, which requires a wallet signature (see [Notification preferences](#notification-preferences)).

- All `GET` read endpoints require no token, API key, or session.
- `POST /faucet` and `POST /ipfs-upload` are not authenticated either. Abuse is contained with per-wallet / per-IP rate limits (see [Rate limits](#rate-limits)) and, for `/ipfs-upload`, strict server-side validation plus Pinata credentials that never leave the server.
- Cross-origin browser access is restricted by an origin allowlist: `ALLOWED_ORIGINS` (comma-separated) plus the built-in defaults `https://bimex.vercel.app`, `https://bimex.mx`, and `http://localhost:5173` when `NODE_ENV=development`. Only allowlisted origins receive an `Access-Control-Allow-Origin` header, so browsers block requests from other origins. This is a browser policy, not authorization — non-browser clients can still reach the endpoints.
- `/faucet` mints Testnet MXNe and is intended for Testnet deployments only.

Every JSON response is sent with `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`, and `Referrer-Policy: no-referrer`.

## Notification preferences

`POST /notificaciones` reads or saves the email preferences of one wallet. Email addresses are private, so the request must be signed by that wallet ([SEP-53](https://github.com/stellar/stellar-protocol/blob/master/ecosystem/sep-0053.md)). The browser never reads the `user_notifications` table directly.

| Field | Type | Description |
| --- | --- | --- |
| `accion` | `string` | `consultar` or `guardar` |
| `direccion` | `string` | Stellar account (`G...`). Passkey accounts (`C...`) are not supported yet. |
| `email` | `string` | Only for `guardar`. Can be empty when `activas` is `false`. |
| `activas` | `boolean` | Only for `guardar` |
| `emitido` | `string` | ISO 8601 UTC timestamp with milliseconds. Must be within 5 minutes of the server time. |
| `firma` | `string` | Base64 signature of the text built by `mensajePreferencias` in `bimex-indexer/preferenciasNotificacion.js` |

`consultar` returns `{ "email": "...", "activas": true }`, with an empty email if nothing is saved. `guardar` returns `{ "exito": true }`. Invalid fields return `400`; an expired or invalid signature returns `401`.

## Upload IPFS

`POST /ipfs-upload`

Server-side proxy that uploads a file to Pinata/IPFS, keeping the Pinata API secret out of the client bundle (see `bimex-indexer/ipfsProxy.js`). Decision record: [`docs/decision-vite-pinata-secret.md`](decision-vite-pinata-secret.md) (issue #145).

### Request body (JSON)

| Field | Type | Description |
| --- | --- | --- |
| `filename` | `string` | Original filename (e.g. `ine.pdf`) |
| `mimeType` | `string` | MIME type — one of `application/pdf`, `image/png`, `image/jpeg` |
| `base64` | `string` | File content encoded as base64 |

### Response

```json
{ "IpfsHash": "Qm..." }
```

### Validation

- Allowed MIME types + matching extension: `.pdf`, `.png`, `.jpg`, `.jpeg`
- Max file size: 10 MB (base64 decoded)
- Body size capped during streaming to avoid buffering oversized payloads in memory
- Returns `400` for invalid types/extensions/base64, oversized files, or missing fields; `502` if Pinata itself fails or isn't configured

### Security

- Reads `PINATA_API_KEY` / `PINATA_SECRET` from environment (server-side only, never `VITE_` prefixed)
- Rate limited (`IPFS_UPLOAD_LIMIT`, default `10`/hour per IP)

## Historical yield

`GET /yield/historico?granularidad=dia|semana|mes&proyecto_id=1`

Aggregates the yield events already stored by the indexer (`eventos` rows with
`tipo = 'yield_reclamado'`) into a time series for the public transparency page
(issue #352). The contract is never queried and the yield is **not** recomputed
per request — the endpoint only buckets what is on chain already.

```json
{
  "granularidad": "semana",
  "proyecto_id": null,
  "desglose_disponible": false,
  "total_yield": 3000,
  "total_cetes": null,
  "total_amm": null,
  "total_eventos": 2,
  "series": [
    {
      "fuente": "total",
      "puntos": [
        { "periodo": "2026-S36", "yield": 1000, "acumulado": 1000, "eventos": 1 },
        { "periodo": "2026-S37", "yield": 2000, "acumulado": 3000, "eventos": 1 }
      ]
    }
  ]
}
```

- `granularidad`: `dia` (default), `semana` (ISO-8601, UTC) or `mes`. Any other
  value returns `400`.
- `proyecto_id`: optional non-negative integer; filters the series to one
  project. Invalid values return `400`.
- Amounts are in MXNe stroops (same unit as the contract), so the frontend
  formats them with `stroopsAMXNe()`.
- `desglose_disponible` is `true` only when the indexed events carry the
  CETES/AMM split. Today they do not: `calcular_yield_detallado()` in the
  contract knows the split, but the emitted `yield` event only publishes the
  total. When the contract starts publishing the split, `series` will also
  include the `cetes` and `amm` entries with no API change.

Implementation: `bimex-indexer/yieldHistorico.js` (pure aggregation + unit
tests), wired in `bimex-indexer/api.js`.

## Rate limits

The API protects public read endpoints and long-lived SSE connections with `bimex-indexer/rateLimiter.js`.

| Scope | Default limit | Key | Notes |
| --- | ---: | --- | --- |
| `/proyectos`, `/eventos`, `/stats`, `/yield/historico` | `60` requests / minute | Client IP | Applies to all `/proyectos*` read routes, `/eventos`, `/stats`, and `/yield/historico`. |
| `/sse` | `5` simultaneous connections | Client IP | Limit checked before opening the stream; connections are released when the HTTP request closes. |
| `/faucet` | `3` requests / hour | Wallet address | Kept wallet-based even when an IP is whitelisted. |
| `/ipfs-upload` | `10` requests / hour | Client IP | Configurable via `IPFS_UPLOAD_LIMIT`. |
| `/notificaciones` | `20` requests / hour | Client IP | |

### Response headers

Rate-limited responses include both RFC 9333-style headers and legacy compatibility headers:

- `RateLimit-Limit`
- `RateLimit-Remaining`
- `RateLimit-Reset`
- `RateLimit-Policy`
- `X-RateLimit-Limit`
- `X-RateLimit-Remaining`
- `X-RateLimit-Reset`
- `Retry-After` on `429 Too Many Requests`

Example blocked response:

```http
HTTP/1.1 429 Too Many Requests
RateLimit-Limit: 60
RateLimit-Remaining: 0
RateLimit-Reset: 41
Retry-After: 41
Content-Type: application/json

{"error":"Demasiadas solicitudes. Intenta de nuevo más tarde.","retry_after":41}
```

## Errors

### Error body format

Every JSON error uses the same shape:

```json
{ "error": "Human-readable message" }
```

Rate-limited responses (`429`) add `retry_after` — seconds until the next allowed request:

```json
{ "error": "Demasiadas solicitudes. Intenta de nuevo más tarde.", "retry_after": 41 }
```

`500` responses never expose internal details: the full error is logged server-side with a context tag (e.g. `[db-read] GET /proyectos`) and the client receives a generic message such as `Error de base de datos` or `Error interno del servidor`.

### HTTP status codes

| Status | When it is returned |
| --- | --- |
| `200 OK` | Successful request. |
| `204 No Content` | `OPTIONS` preflight response. |
| `400 Bad Request` | Malformed JSON body, missing required fields, invalid `/ipfs-upload` file type/extension/base64/size (> 10 MB), non-integer `:id` in `/proyectos/:id[/aportaciones]`, or invalid Stellar address in `/backers/:address/aportaciones`. |
| `404 Not Found` | Unknown route, or `GET /proyectos/:id` for an id that does not exist. |
| `405 Method Not Allowed` | A non-`GET` request to any route other than `POST /faucet` and `POST /ipfs-upload`. |
| `413 Payload Too Large` | `POST /faucet` body exceeds `MAX_BODY_BYTES` (default 64 KiB). |
| `429 Too Many Requests` | A rate limit was exceeded (see [Rate limits](#rate-limits)). |
| `500 Internal Server Error` | Database or unexpected server error. |
| `502 Bad Gateway` | `/ipfs-upload` could not complete the upload to Pinata (Pinata error, or credentials not configured). |

## Configuration

| Variable | Default | Description |
| --- | --- | --- |
| `RATE_LIMIT_PUBLIC_MAX` | `60` | Max requests per public endpoint window. |
| `RATE_LIMIT_PUBLIC_WINDOW_MS` | `60000` | Public endpoint fixed-window size in milliseconds. |
| `RATE_LIMIT_SSE_MAX_CONNECTIONS` | `5` | Max concurrent `/sse` connections per IP. |
| `RATE_LIMIT_SSE_SUPABASE_TTL_SECONDS` | `90` | TTL to auto-expire orphaned shared SSE slots if a process dies. |
| `RATE_LIMIT_SSE_SUPABASE_HEARTBEAT_MS` | `30000` | Interval used to refresh shared SSE slots while a connection is alive. |
| `RATE_LIMIT_FAUCET_MAX` | `3` | Max faucet calls per wallet. |
| `RATE_LIMIT_FAUCET_WINDOW_MS` | `3600000` | Faucet fixed-window size in milliseconds. |
| `RATE_LIMIT_STORE` | `supabase` | `supabase` uses the shared Supabase RPC when available; `memory` forces in-process buckets. |
| `RATE_LIMIT_WHITELIST_IPS` | empty | Comma-separated exact IPs or IPv4 CIDRs that bypass IP-based public/SSE limits. |
| `RATE_LIMIT_TRUSTED_IPS` / `INTERNAL_IP_WHITELIST` / `FRONTEND_VERCEL_IP_WHITELIST` | empty | Additional whitelist aliases. |
| `YIELD_HISTORICO_MAX_EVENTOS` | `5000` | Max indexed yield events read per `/yield/historico` request. |
| `ALLOWED_ORIGINS` | empty | Extra comma-separated origins allowed by CORS (see [Authentication](#authentication)). |
| `MAX_BODY_BYTES` | `65536` | Max request body for `POST /faucet`; larger bodies get `413`. |
| `PUBLIC_CACHE_SECONDS` | `15` | `Cache-Control: max-age` for cacheable public `GET` responses. |

The API reads the client IP from `X-Forwarded-For`, then `X-Real-IP`, then the socket remote address. Deploy behind a trusted reverse proxy so these headers cannot be spoofed.

## Shared Supabase store

Apply the migrations in `supabase/migrations/` (see `docs/migraciones-supabase.md`) to create:

- `rate_limit_buckets`: shared fixed-window counters.
- `rate_limit_blocked_events`: review log for blocked requests.
- `rate_limit_sse_connections`: shared active SSE connection slots with TTL cleanup.
- `consume_rate_limit_bucket(...)`: atomic RPC for fixed-window limits.
- `acquire_sse_connection(...)`, `heartbeat_sse_connection(...)`, `release_sse_connection(...)`: RPCs for shared SSE connection limits.
- `cleanup_rate_limit_data(...)`: batched retention cleanup RPC (see below).

The legacy `faucet_rate_limit` table is dropped by migration
`supabase/migrations/20261221000400_rate_limit_retention.sql`; it had no writes in the
codebase (`POST /faucet` is limited through `rate_limit_buckets` via
`enforceFixedWindowRateLimit`).

If Supabase is unavailable, the API falls back to in-memory buckets automatically.

### Retention and scheduled cleanup (#485)

| Table | Retention | Notes |
| --- | --- | --- |
| `rate_limit_buckets` | expired for more than **1 day** (grace period) | active buckets are never deleted |
| `rate_limit_sse_connections` | until `expires_at` | live slots refresh `expires_at` via heartbeat |
| `rate_limit_blocked_events` | **30 days** | stores IP + user agent, so a short retention also limits privacy exposure |
| `faucet_rate_limit` | **dropped** | unused legacy table removed by migration |

Cleanup runs automatically **inside the indexer process** (`bimex-indexer/index.js`
starts `jobs/limpiezaRateLimit.js`): first run at startup, then every
`RATE_LIMIT_CLEANUP_INTERVAL_MS` (default 6 h). The job calls
`cleanup_rate_limit_data(p_blocked_log_retention, p_bucket_grace, p_batch_size)` in
batches (default 1000 rows per table per call) until every table returns less than
a batch, so each RPC call is its own short transaction and does not lock the tables.
The scheduler lives in `index.js`: when only `api.js` runs, use an external cron.
This avoids depending on `pg_cron`, which is not enabled by default on Supabase.

| Variable | Default | Description |
| --- | --- | --- |
| `RATE_LIMIT_CLEANUP_ENABLED` | `true` | Set to `false` to disable the in-process scheduler (e.g. when an external cron runs the job). |
| `RATE_LIMIT_CLEANUP_INTERVAL_MS` | `21600000` | Scheduler interval (6 hours; capped at 2147483647, ~24 days). |
| `RATE_LIMIT_CLEANUP_BATCH_SIZE` | `1000` | Rows deleted per table per RPC call (capped at 10000). |
| `RATE_LIMIT_CLEANUP_MAX_BATCHES` | `50` | Safety cap of RPC calls per run; leftovers are cleaned on the next tick. |
| `RATE_LIMIT_BLOCKED_RETENTION_DAYS` | `30` | Retention for `rate_limit_blocked_events`. |
| `RATE_LIMIT_BUCKET_GRACE_DAYS` | `1` | Grace period after a bucket expires. |

The job can also be invoked manually or from an external cron:

```bash
cd bimex-indexer
npm run limpieza-rate-limit                        # apply cleanup
node jobs/limpiezaRateLimit.js --dry-run           # show config, delete nothing
node jobs/limpiezaRateLimit.js --batch-size 500 --max-batches 20
```

Logs are structured JSON with the `[rate-limit-cleanup]` route, e.g.
`{"level":"info","route":"rate-limit-cleanup","msg":"Cleanup finished","deleted":{"buckets":120,"sse":5,"blocked":103},"batches":2,"done":true}`.
Errors are logged at `error` level and the job returns a non-zero exit code when
run standalone; the in-process scheduler keeps running on the next interval.

## Running tests

```bash
cd bimex-indexer
npm test
```
