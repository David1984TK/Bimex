// ─── Columnas explícitas por consulta (#484) ───────────────────────────────
// Listas de columnas que el indexer pide a Supabase en cada consulta.
// Fijan el contrato de la API: una columna nueva en la tabla no se filtra a
// las respuestas hasta que se agregue aquí a propósito. Esquema de referencia:
// supabase/migrations/ (baseline + migraciones). Campos por endpoint: docs/api.md.

// GET /proyectos y GET /proyectos/:id: todas las columnas públicas de `proyectos`.
export const COLUMNAS_PROYECTO_PUBLICO =
  'id,dueno,nombre,meta,total_aportado,yield_entregado,estado,motivo_rechazo,created_at';

// GET /proyectos/:id/aportaciones: todas las columnas de `aportaciones`.
export const COLUMNAS_APORTACION_PUBLICA = 'proyecto_id,contribuidor,monto,retirado,timestamp';

// GET /backers/:address/aportaciones: aportación + nombre y estado del proyecto.
export const COLUMNAS_APORTACION_CON_PROYECTO = `${COLUMNAS_APORTACION_PUBLICA},proyectos(nombre,estado)`;

// GET /eventos: sin `contract_id`. `fn_name` se mantiene: varios símbolos
// comparten `tipo` (p. ej. pausar/reanudar → admin_action,
// aprobar/rechazar → cambio_estado).
export const COLUMNAS_EVENTO_PUBLICO = 'id,tipo,fn_name,data,ledger,tx_hash,timestamp';

// GET /audit (JSON y CSV): sin `recorded_at` (hora de inserción del indexer).
export const COLUMNAS_AUDIT_PUBLICO = 'id,action,actor_address,target,metadata,tx_hash,block_time';

// GET /impacto: lo que lee el handler (id, yield_entregado, created_at,
// total_recaudado) más lo que se expone al frontend vía `...p` (nombre, meta,
// estado).
export const COLUMNAS_PROYECTO_IMPACTO =
  'id,nombre,meta,estado,yield_entregado,created_at,total_recaudado';
export const COLUMNAS_APORTACION_IMPACTO = 'proyecto_id,monto,retirado';
// `ledger` solo se usa en .order(), que no necesita la columna en el select.
export const COLUMNAS_EVENTO_IMPACTO = 'tipo,data,tx_hash,timestamp';

// getProyecto(): processor.js lee nombre, dueno, meta y total_aportado para
// los hitos de financiamiento. `total_aportado` lo mantiene un trigger en
// `proyectos` (#481), así que se lee en una sola consulta.
export const COLUMNAS_PROYECTO_HITOS = 'nombre,dueno,meta,total_aportado';
