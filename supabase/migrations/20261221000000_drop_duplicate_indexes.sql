-- Remove duplicate/redundant indexes on aportaciones (#480).
-- The primary key (proyecto_id, contribuidor) already covers proyecto_id,
-- so no separate index on aportaciones(proyecto_id) is needed.
-- One index on aportaciones(contribuidor) is kept.

drop index if exists public.aportaciones_proj_idx;
drop index if exists public.aportaciones_backer_idx;
drop index if exists public.idx_aportaciones_proyecto_id;
