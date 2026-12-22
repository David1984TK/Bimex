-- Add missing constraints (#480).
-- Constraints are added NOT VALID and then validated so the migration can be
-- applied safely on production after checking existing data (see
-- docs/migraciones-supabase.md). On a clean database validation passes at once.

-- ─── proyectos ───────────────────────────────────────────────────────────────

alter table proyectos
  add constraint proyectos_estado_check
  check (estado in ('EnRevision', 'EtapaInicial', 'EnProgreso', 'Liberado', 'Abandonado', 'Rechazado'))
  not valid;

alter table proyectos
  add constraint proyectos_meta_check
  check (meta >= 0)
  not valid;

alter table proyectos
  add constraint proyectos_total_aportado_check
  check (total_aportado >= 0)
  not valid;

alter table proyectos
  add constraint proyectos_yield_entregado_check
  check (yield_entregado >= 0)
  not valid;

alter table proyectos validate constraint proyectos_estado_check;
alter table proyectos validate constraint proyectos_meta_check;
alter table proyectos validate constraint proyectos_total_aportado_check;
alter table proyectos validate constraint proyectos_yield_entregado_check;

-- ─── aportaciones ────────────────────────────────────────────────────────────

alter table aportaciones
  add constraint aportaciones_monto_check
  check (monto >= 0)
  not valid;

alter table aportaciones validate constraint aportaciones_monto_check;

-- ─── project_events ──────────────────────────────────────────────────────────

alter table project_events
  add constraint project_events_project_id_fkey
  foreign key (project_id) references proyectos(id) on delete cascade
  not valid;

alter table project_events validate constraint project_events_project_id_fkey;
