# Migraciones de Supabase

`supabase/migrations/` es la **única fuente de verdad** del esquema de base de datos de Bimex.
Los archivos históricos (`bimex-indexer/schema.sql`, `bimex-indexer/supabase/*.sql`) se eliminaron en #480; su contenido está consolidado en la migración baseline.

## Estructura

```
supabase/
├── config.toml                 # Configuración de Supabase CLI
├── ci_bootstrap.sql            # Roles (anon, authenticated, service_role) y publicación supabase_realtime para CI/Postgres plano
├── tests/
│   └── total_aportado_test.sql # Test SQL del trigger de totales (corre en el job de esquema)
└── migrations/
    ├── 20260101000000_baseline.sql             # Esquema consolidado (tablas, índices, funciones, RLS, realtime)
    ├── 20261014_api_optimizations.sql          # obtener_stats_agregadas + índices de API
    ├── 20261221000000_drop_duplicate_indexes.sql
    ├── 20261221000100_constraints.sql
    ├── 20261221000200_indexer_state.sql        # Cursor explícito del indexer
    └── 20261221000300_total_aportado_trigger.sql # Trigger total_aportado/total_recaudado + backfill
```

Las migraciones se aplican en orden alfabético (timestamp `YYYYMMDDHHMMSS_nombre.sql`).

## Baseline: cómo se verificó la equivalencia

La migración `20260101000000_baseline.sql` se construyó consolidando:

- `bimex-indexer/schema.sql` (tablas base, índices, funciones RPC, RLS de `audit_log`, publicación `supabase_realtime`)
- `bimex-indexer/supabase/migration_notifications.sql` (`user_notifications`, `project_events`, trigger `updated_at`, RLS)
- `bimex-indexer/supabase/migration_reporte_mensual.sql` (`reportes_mensuales`, `yield_snapshots`, columna `locale`, RLS)
- `supabase/migrations/20261014_api_optimizations.sql` se conserva como migración posterior.

Verificación reproducible:

1. En una base vacía (o `supabase start`), aplicar todas las migraciones:
   ```bash
   psql -v ON_ERROR_STOP=1 -f supabase/ci_bootstrap.sql
   for f in $(find supabase/migrations -maxdepth 1 -name '*.sql' | sort); do
     psql -v ON_ERROR_STOP=1 -f "$f"
   done
   ```
2. Comparar el esquema resultante contra el proyecto de producción con:
   ```bash
   pg_dump --schema-only --no-owner --no-privileges "$SUPABASE_DB_URL_PROD" > /tmp/prod.sql
   pg_dump --schema-only --no-owner --no-privileges "postgresql://postgres:postgres@localhost:5432/bimex" > /tmp/local.sql
   diff -u /tmp/prod.sql /tmp/local.sql
   ```
   o, con Supabase CLI enlazado (`supabase link`):
   ```bash
   supabase db diff --linked
   ```
   Las únicas diferencias esperadas son los índices duplicados eliminados
   (`aportaciones_proj_idx`, `aportaciones_backer_idx`, `idx_aportaciones_proyecto_id`),
   las constraints nuevas, la tabla `indexer_state`, la columna `proyectos.total_recaudado`,
   el trigger de totales sobre `aportaciones` y la versión actualizada de
   `obtener_stats_agregadas()`.
3. En producción, marcar el baseline como aplicado **sin ejecutar su SQL**
   (`supabase migration repair --status applied 20260101000000`) solo después de confirmar
   la equivalencia con el diff anterior. No ejecutar el baseline sobre producción: sus
   `create policy` / `alter publication` no son idempotentes frente a objetos existentes.

## Flujo para un cambio de esquema

1. Crear la migración con el timestamp UTC actual:
   ```bash
   supabase migration new nombre_descriptivo
   # edita supabase/migrations/<timestamp>_nombre_descriptivo.sql
   ```
2. Escribir SQL seguro para datos existentes:
   - Añadir columnas con `if not exists` y default/nullable.
   - Añadir constraints con `not valid`, revisar datos, luego `validate constraint`.
   - Usar `drop index if exists` / `create index if not exists`.
3. Probar sobre base limpia local:
   ```bash
   supabase start
   supabase db reset        # aplica todas las migraciones en orden
   ```
   El job `Esquema Supabase` de `.github/workflows/ci.yml` hace la misma verificación en cada PR
   (Postgres 17 efímero + `supabase/ci_bootstrap.sql` + todas las migraciones + `supabase/tests/*.sql` + `verify_rls.sql`).
4. Aplicar en staging:
   ```bash
   supabase link --project-ref <REF_STAGING>
   supabase db push
   ```
   Ejecutar los smoke tests y `bimex-indexer/verify_rls.sql` contra staging.
5. Aplicar en producción **con respaldo reciente** (ver `.github/workflows/backup.yml` y
   `.github/workflows/restore-verify.yml`):
   ```bash
   # confirmar backup del día y restore-verify en verde primero
   supabase link --project-ref <REF_PROD>
   supabase db push --dry-run   # revisar SQL pendiente
   supabase db push
   ```

## Orden de despliegue de las migraciones de diciembre de 2026

1. **Respaldo reciente y verificado.** Sin él, no sigas.
2. **Cambia `SUPABASE_KEY` del indexer a la clave `service_role`** y reinícialo.
   `20261222000100_rls_tablas_indexer.sql` activa RLS: con la clave anon, el indexer deja de poder
   escribir. Al arrancar, el indexer registra un error si detecta la clave anon.
3. **Aplica las migraciones** (`supabase db push`).
4. **Despliega el código del indexer después.** Necesita `indexer_state`, `proyectos.total_recaudado` y
   `registrar_evento_indexado`. Si se despliega antes, no pierde eventos (reintenta hasta que existan), pero fallan los
   endpoints que leen `total_recaudado`.
   El indexer anterior sigue funcionando con las migraciones aplicadas.
   Excepción: con `20261222000200_rls_user_notifications.sql`, el panel de notificaciones de Mi Cuenta deja de
   funcionar hasta que estén desplegados el indexer (`POST /notificaciones`) y el frontend nuevos.
5. Ejecuta `bimex-indexer/verify_rls.sql`: falla si un rol público puede escribir o leer lo que no debe.

### Montos anteriores

Antes de `registrar_evento_indexado`, cada aportación adicional reemplazaba el monto previo del
contribuidor en lugar de sumarse. La migración **no** corrige esas filas: `eventos` no guarda quién aportó.
Compáralas con `obtener_aportacion` del contrato y corrige `aportaciones.monto`; el trigger ajusta los
totales del proyecto.

## Antes de aplicar constraints en producción

Las constraints de `20261221000100_constraints.sql` se añaden `not valid` y luego se validan.
Si hay filas existentes que no cumplen, la validación falla. Revisa primero:

```sql
select id, estado from proyectos
where estado is not null and estado not in ('EnRevision','EtapaInicial','EnProgreso','Liberado','Abandonado','Rechazado');
select count(*) from proyectos where meta < 0 or total_aportado < 0 or yield_entregado < 0;
select count(*) from aportaciones where monto < 0;
select count(*) from project_events pe
left join proyectos p on p.id = pe.project_id where p.id is null;
```

Corrige las filas reportadas (o coordina con el responsable de datos) antes del `db push`.

## Rollback

Las migraciones de Supabase son forward-only; no hay down-migrations automáticas.
Para revertir un cambio:

1. Escribe una **migración nueva** que deshaga el cambio (por ejemplo `alter table ... drop constraint ...`,
   `drop table if exists ...`, `create index if not exists ...`).
2. Si el cambio es destructivo o urgente en producción, restaura el backup previo con el
   runbook [`docs/runbook-restore-db.md`](runbook-restore-db.md) usando el respaldo cifrado en R2.
3. Nunca edites una migración ya aplicada en remoto: `supabase db push` detecta divergencia en el
   historial (`supabase_migrations.schema_migrations`).

## Indexer y cursor

`20261221000200_indexer_state.sql` crea `indexer_state (id, last_ledger, updated_at)`.
El indexer escribe el cursor tras cada página procesada (`processBatch` → `saveCursor`) y lo lee
al arrancar en `getStartLedger()`, con fallback a `max(eventos.ledger) + 1` si la tabla está vacía.

## Totales de proyectos (`total_aportado` y `total_recaudado`)

`20261221000300_total_aportado_trigger.sql` añade `proyectos.total_recaudado` y crea el trigger
`trg_aportaciones_totales_proyecto` sobre `aportaciones`:

- `proyectos.total_aportado` = **capital activo**: `sum(monto)` de las aportaciones con
  `retirado = false`. Es la misma semántica que `total_aportado` en el contrato.
- `proyectos.total_recaudado` = **total histórico recaudado**: `sum(monto)` de todas las
  aportaciones, incluidas las retiradas. Quien retira y vuelve a aportar cuenta una sola vez, con el
  monto nuevo.

El trigger ajusta ambos valores en `insert`, `update` (incluido upsert sobre la misma fila
`proyecto_id, contribuidor` y cambios de `monto` o `retirado`) y `delete`.

La migración incluye un backfill idempotente que recalcula ambas columnas desde `aportaciones`, con las escrituras
a esa tabla bloqueadas mientras corre.
En producción, ejecutar esa migración en una ventana controlada y coordinada con quien administra
Supabase: el `update` bloquea las filas de `proyectos` mientras recalcula. Mientras no se aplique,
los valores de `total_aportado` pueden estar desactualizados.

El job `Esquema Supabase` de CI ejecuta `supabase/tests/total_aportado_test.sql` después de
aplicar todas las migraciones. El script prueba insert, upsert, retiro, reactivación y delete
dentro de una transacción con `rollback`.
