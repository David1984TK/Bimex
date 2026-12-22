# Bimex Indexer

El indexer es un servicio en Node.js que realiza polling del RPC de Stellar para detectar eventos del contrato inteligente Bimex on-chain, sincroniza esta información con Supabase y proporciona APIs REST y de eventos Server-Sent Events (SSE) para el frontend.

## Instalación y Configuración

Requiere **Node.js 22 o superior**: con versiones anteriores el cliente de Supabase falla al arrancar.

1. Ingresa a la carpeta del indexer:
   ```bash
   cd bimex-indexer
   ```

2. Copia el archivo `.env.example` a `.env` y configura tus variables de entorno:
   ```bash
   cp .env.example .env
   ```

3. Instala las dependencias y arranca el servicio:
   ```bash
   npm install
   npm start
   ```

## Esquema de base de datos y migraciones

La única fuente de verdad del esquema es `supabase/migrations/` (en la raíz del repo).
Los archivos históricos `bimex-indexer/schema.sql` y `bimex-indexer/supabase/*.sql`
se eliminaron en #480; su contenido está en la migración baseline.

- Crear una migración nueva: `supabase migration new <nombre>` y editarla en
  `supabase/migrations/<timestamp>_<nombre>.sql`.
- Probar localmente: `supabase start && supabase db reset`.
- Aplicar en staging/producción: `supabase link` + `supabase db push` (con backup reciente).
- Rollback: escribir una migración nueva que deshaga el cambio, o restaurar el backup
  con `docs/runbook-restore-db.md`.

Flujo completo, verificación de equivalencia del baseline y precauciones antes de
constraints: [`docs/migraciones-supabase.md`](../docs/migraciones-supabase.md).

## Cursor del indexer

El indexer guarda su cursor en la tabla `indexer_state` (columna `last_ledger`, que
contiene el siguiente ledger a consultar). Se escribe después de cada página procesada
y se lee al arrancar; si la tabla está vacía, usa `max(eventos.ledger) + 1` como
fallback. Así no vuelve a escanear ledgers que no produjeron eventos del contrato.

El `cursor` que devuelve `getEvents` es otra cosa: un texto que solo sirve para pedir la
página siguiente. No se persiste.

El RPC solo conserva una ventana reciente de ledgers. Si el indexer estuvo detenido más
tiempo, registra el hueco (`El RPC ya no conserva estos ledgers`) y sigue desde el más
antiguo disponible: esos eventos no se indexan.

## Registro de eventos

Cada evento se guarda junto con sus efectos (proyecto, aportación, `audit_log`) en una sola
transacción, con la función SQL `registrar_evento_indexado`. Si el evento ya existía no aplica
nada, así que releer un ledger es seguro. `aportar` publica el monto de esa aportación, no el
total del contribuidor: la función los suma.

## Totales de proyectos

`proyectos.total_aportado` (capital activo) y `proyectos.total_recaudado` (total
histórico recaudado) los mantiene un trigger sobre `aportaciones`
(`supabase/migrations/20261221000300_total_aportado_trigger.sql`, #481). Para los
hitos de financiamiento, `getProyecto()` lee `total_aportado` directamente de
`proyectos` en una sola consulta. La semántica completa está en `docs/api.md`.

## CORS

El indexer solo acepta solicitudes cross-origin desde orígenes conocidos definidos en la variable de entorno `ALLOWED_ORIGINS` (coma-separados, sin espacios).

### Agregar un origen

1. Edita `ALLOWED_ORIGINS` en el `.env` del indexer:
   ```env
   ALLOWED_ORIGINS=https://bimex.vercel.app,https://bimex.mx,https://tudominio.com
   ```
2. Si el nuevo origen necesita acceder a endpoints protegidos (faucet, SSE), debe estar en esta lista.
3. Los endpoints públicos de solo lectura (`/proyectos`, `/eventos`, `/stats`, `/yield/historico`) también respetan esta lista.

### Orígenes por defecto (fallback)

Si no se define `ALLOWED_ORIGINS`, el indexer permite:
- `https://bimex.vercel.app`
- `https://bimex.mx`
- `http://localhost:5173` (solo cuando `NODE_ENV=development`)

## Endpoint de Salud (`GET /health`)

El indexer expone un endpoint de salud HTTP básico en el puerto configurado por la variable de entorno `HEALTH_PORT` (por defecto `3001`).

### Ejemplo de uso:

```bash
curl http://localhost:3001/health
```

### Respuesta de ejemplo (JSON):

```json
{
  "status": "ok",
  "ultimoLedger": 158432,
  "txProcesadas": 42,
  "ultimaActualizacion": "2026-05-30T11:20:00.000Z",
  "supabaseOk": true,
  "rpcLatencyMs": 145
}
```

### Campos:
- `status`: Estado general del indexer (`"ok"`).
- `ultimoLedger`: El número del último ledger indexado procesado de Stellar.
- `txProcesadas`: Total de transacciones exitosas del contrato parseadas y registradas por el indexer desde que se inició.
- `ultimaActualizacion`: Timestamp ISO de la última vez que se completó un ciclo de polling.
- `supabaseOk`: Estado de salud de la conexión con la base de datos Supabase. Cambia a `false` si el último intento de guardado (upsert/rpc) falló tras todos sus reintentos.
- `rpcLatencyMs`: Tiempo de latencia en milisegundos de la última llamada RPC realizada al nodo de Stellar.

## Robustez y Mecanismo de Reintento

Para garantizar la tolerancia a fallos ante caídas de red o cortes temporales de Supabase:
- Todas las operaciones de escritura (upserts/rpc) en la base de datos se ejecutan a través de un mecanismo de **reintento automático con Backoff Exponencial**.
- Se realizan hasta **3 intentos** de manera automática.
- El retraso entre intentos aumenta exponencialmente (`500ms`, `1000ms`, `2000ms`), previniendo saturación y permitiendo la recuperación del servicio base.

## Retención y limpieza de tablas de rate limit (#485)

Las tablas de rate limit en Supabase reciben escrituras en cada request/conexión, así que el indexer limpia periódicamente las filas vencidas con la función SQL `cleanup_rate_limit_data(...)` (migración `supabase/migrations/20261221000400_rate_limit_retention.sql`).

| Tabla | Retención | Detalle |
| --- | --- | --- |
| `rate_limit_buckets` | expirados hace más de **1 día** | período de gracia; los buckets vigentes no se tocan |
| `rate_limit_sse_connections` | hasta `expires_at` | las conexiones vivas refrescan `expires_at` con heartbeat |
| `rate_limit_blocked_events` | **30 días** | guarda IP y user agent; retención corta también limita exposición de privacidad |
| `faucet_rate_limit` | **eliminada** | tabla legacy sin escrituras en el código (`POST /faucet` usa `rate_limit_buckets`) |

### Cómo se programa

- **En proceso (por defecto):** `index.js` arranca `jobs/limpiezaRateLimit.js` al iniciar y lo repite cada `RATE_LIMIT_CLEANUP_INTERVAL_MS` (default 6 h). Si solo corres `api.js`, no hay limpieza automática: usa un cron externo. No requiere `pg_cron` ni un cron externo.
- **Manual o cron externo:** `npm run limpieza-rate-limit` (o `node jobs/limpiezaRateLimit.js --dry-run`). Si se usa cron externo, poner `RATE_LIMIT_CLEANUP_ENABLED=false` para no duplicar.
- La limpieza se hace **por lotes** (`RATE_LIMIT_CLEANUP_BATCH_SIZE`, default 1000 filas por tabla por llamada RPC) en un loop hasta que no quedan filas vencidas o se alcanza `RATE_LIMIT_CLEANUP_MAX_BATCHES` (default 50); cada llamada RPC es su propia transacción corta.

Variables de entorno (ver `.env.example`):

| Variable | Default | Descripción |
| --- | --- | --- |
| `RATE_LIMIT_CLEANUP_ENABLED` | `true` | `false` desactiva el scheduler en proceso |
| `RATE_LIMIT_CLEANUP_INTERVAL_MS` | `21600000` | intervalo del scheduler (6 h; máx. 2147483647, ~24 días) |
| `RATE_LIMIT_CLEANUP_BATCH_SIZE` | `1000` | filas borradas por tabla y por llamada (máx. 10000) |
| `RATE_LIMIT_CLEANUP_MAX_BATCHES` | `50` | tope de llamadas RPC por ejecución |
| `RATE_LIMIT_BLOCKED_RETENTION_DAYS` | `30` | retención de `rate_limit_blocked_events` |
| `RATE_LIMIT_BUCKET_GRACE_DAYS` | `1` | gracia tras expirar un bucket |

### Cómo verificar que corre

1. **Logs del indexer:** busca el route `rate-limit-cleanup`, por ejemplo:
   ```json
   {"ts":"...","level":"info","route":"rate-limit-cleanup","msg":"Cleanup finished","deleted":{"buckets":120,"sse":5,"blocked":103},"batches":2,"done":true}
   ```
   Al arrancar el proceso aparece `Scheduler started`; los errores se loguean como `Cleanup failed` con `err`.
2. **Ejecución manual:**
   ```bash
   cd bimex-indexer
   npm run limpieza-rate-limit
   ```
   Devuelve `ok: true` y los conteos; si falla (Supabase caído, sin credenciales) sale con código 1.
3. **En Supabase:** `select count(*) from rate_limit_buckets where expires_at < now() - interval '1 day';` debe quedar en 0 tras una ejecución; `select to_regclass('public.faucet_rate_limit');` debe devolver `null`.
4. **Tests:** `npm run test:coverage` cubre el job con Supabase mockeado (`tests/limpiezaRateLimit.test.js`). El test SQL `supabase/tests/rate_limit_retention_test.sql` valida la función contra Postgres real y corre en el job `Esquema Supabase` de CI.
