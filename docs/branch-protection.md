# Runbook: Branch protection en `main` (#336)

`main` despliega automáticamente a producción vía Vercel. Esta regla busca que
ningún cambio llegue a producción sin CI en verde y sin revisión de los CODEOWNERS.

> **Mientras nadie ejecute el script, los checks de CI no son obligatorios.** Lo que hoy
> protege `main` es el ruleset descrito abajo, que no exige ninguno.

> **Estado:** la regla se define en este documento y se aplica con
> `scripts/configurar-branch-protection.sh`. Aplicarla requiere una cuenta con
> permisos de **admin** en el repo (no se puede hacer vía PR); el script es
> idempotente, así que re-ejecutarlo tras cambios en los workflows actualiza la regla.

## Relación con el ruleset `Protect main`

`main` ya tiene un ruleset activo (**Settings → Rules → Rulesets**). A diciembre de 2026
exige PR con 1 aprobación, hilos resueltos e historial lineal, y bloquea el borrado y el
force push. No exige checks de CI ni revisión de CODEOWNERS, y el rol admin puede saltárselo.

Este script crea además una *branch protection* clásica. GitHub aplica ambas y gana la
opción más estricta de cada ajuste. Por eso `required_linear_history: false` en el script
no desactiva el historial lineal del ruleset. Para ver las dos:
`bash scripts/configurar-branch-protection.sh --show`.

## Checks requeridos

Son los nombres **exactos** del job en `.github/workflows/*.yml` (GitHub usa el
`name:` del job como nombre del check):

| Check requerido | Workflow | Job | Dispara en |
|-----------------|----------|-----|------------|
| `Contrato Soroban` | `CI` (`ci.yml`) | `contract` | todo PR a `main` |
| `Frontend React` | `CI` (`ci.yml`) | `frontend` | todo PR a `main` |
| `Indexer Node.js` | `CI` (`ci.yml`) | `indexer` | todo PR a `main` |
| `CodeQL` | `CI` (`ci.yml`) | `codeql` | todo PR a `main` |
| `Playwright E2E – Chromium` | `E2E Tests (Playwright)` (`e2e.yml`) | `e2e` | todo PR a `main` |

**Regla de oro:** un check solo puede ser requerido si su workflow se dispara en
**todos** los PRs a `main`. Si un workflow tiene filtro `paths:`, un PR que no toca
esas rutas deja el check en estado *Expected* y bloquea el merge para siempre.

- `e2e.yml` ya se ajustó para dispararse en todos los PRs a `main`: el job detecta
  si hubo cambios en `bimex-frontend/` y, si no los hay, omite los pasos pesados
  reportando éxito igualmente.
- `Rust SAST` (`Clippy security lints`, filtrado por `bimex/**`) y `Lighthouse CI`
  **no** se marcan como requeridos por ese motivo (Lighthouse además tiene umbrales
  de performance que fluctúan entre runners).
- `Gitleaks` y `Esquema Supabase` también corren en todos los PRs; se recomienda agregarlos
  con `EXTRA_CHECKS="Gitleaks,Esquema Supabase"` (no estaban en el alcance original de #336).

## Ajustes de la regla

| Ajuste | Valor | Motivo |
|--------|-------|--------|
| Require a pull request before merging | ✅ | nada entra directo a `main` |
| Require approvals | `1` | al menos una revisión |
| Dismiss stale pull request approvals when new commits are pushed | ✅ | una aprobación no cubre commits nuevos |
| Require review from Code Owners | ✅ | ver `.github/CODEOWNERS` |
| Require conversation resolution before merging | ✅ | ningún hilo abierto al mergear |
| Require branches to be up to date before merging | ✅ | CI corre sobre el estado real que llega a prod |
| Require status checks to pass | ✅ | los 5 de la tabla de arriba |
| Do not allow force pushes | ✅ | `main` es inmutable |
| Do not allow deletions | ✅ | evita borrar la rama de producción |
| Include administrators | `false` (default del script) | ver nota abajo |

### Sobre `Include administrators` y CODEOWNERS

Hoy `.github/CODEOWNERS` tiene un único owner (`@David1984TK`). GitHub no permite
aprobar el PR propio, así que con *Include administrators* activado + CODEOWNERS
obligatorio, el maintainer no podría mergear ningún PR propio: quedaría bloqueado
él mismo. Por eso el script deja `ENFORCE_ADMINS=false` (un admin puede hacer
bypass de la regla, tanto de review como de status checks).

Recomendación a futuro (no bloquea #336): agregar un segundo CODEOWNER y entonces
sí activar `ENFORCE_ADMINS=true` para que nadie pueda saltarse la revisión.

Mientras `Include administrators` esté desmarcado, un admin **sí** puede mergear
saltándose la regla (GitHub lo registra como *bypass* en el historial del PR). Es el
precio de que el repo funcione con un solo maintainer; cualquier otro colaborador
queda sujeto a CI + review sin excepción.

## Aplicar la regla

### Opción A — script (recomendado, idempotente)

Requiere [`gh`](https://cli.github.com/) autenticado con permisos de admin:

```bash
gh auth login
bash scripts/configurar-branch-protection.sh --dry-run   # revisa el payload
bash scripts/configurar-branch-protection.sh             # aplica
bash scripts/configurar-branch-protection.sh --show      # verifica
```

Variantes:

```bash
# agregar Gitleaks como check requerido
EXTRA_CHECKS="Gitleaks" bash scripts/configurar-branch-protection.sh

# activar enforcement para admins (solo con 2+ CODEOWNERS)
ENFORCE_ADMINS=true bash scripts/configurar-branch-protection.sh

# no exigir rama al día
REQUIRE_UP_TO_DATE=false bash scripts/configurar-branch-protection.sh
```

### Opción B — UI de GitHub

1. **Settings → Branches → Add branch protection rule** (o **Edit** si ya existe
   una regla para `main`).
2. **Branch name pattern:** `main`.
3. Marca **Require a pull request before merging** y configura:
   - Required approving reviews: `1`
   - ✅ Dismiss stale pull request approvals when new commits are pushed
   - ✅ Require review from Code Owners
   - ✅ Require conversation resolution before merging
4. Marca **Require status checks to pass before merging**:
   - ✅ Require branches to be up to date before merging
   - Busca y agrega: `Contrato Soroban`, `Frontend React`, `Indexer Node.js`,
     `CodeQL`, `Playwright E2E – Chromium`.
   - Si un check no aparece en el buscador es porque todavía no corrió en ningún PR;
     abre/actualiza un PR primero o aplica la regla con el script (la API no exige
     que el check haya existido antes).
5. Desmarca **Allow force pushes** y **Allow deletions**.
6. Deja **Include administrators** desmarcado mientras haya un solo CODEOWNER.
7. **Create / Save changes**.

## Verificación

```bash
gh api repos/David1984TK/Bimex/branches/main/protection --jq '{
  checks: .required_status_checks.contexts,
  strict: .required_status_checks.strict,
  codeowners: .required_pull_request_reviews.require_code_owner_reviews,
  approvals: .required_pull_request_reviews.required_approving_review_count,
  force_push: .allow_force_pushes.enabled,
  deletions: .allow_deletions.enabled,
  admins: .enforce_admins.enabled
}'
```

O en la UI: **Settings → Branches** debe listar la regla de `main` con el candado
activo, y un PR abierto debe mostrar los checks requeridos y pedir review del
CODEOWNER antes de habilitar **Merge**.

## Troubleshooting

### Un check queda en "Expected — Waiting for status to be reported"

- El nombre en la regla no coincide con el `name:` del job. Los nombres deben ser
  idénticos (incluido el guion `–` de `Playwright E2E – Chromium`).
- El workflow tiene filtro `paths:` y el PR no toca esas rutas. Quita el filtro en
  `pull_request` o saca ese check de los requeridos.

- El PR viene de un fork y sus workflows esperan aprobación. Un mantenedor debe pulsar
  **Approve and run workflows** en el PR, después de revisar los cambios.

### Renombré un job y ahora todos los PRs están bloqueados

Actualiza la regla con el nombre nuevo:

```bash
REQUIRED_CHECKS="Nombre Nuevo,Contrato Soroban,Frontend React,Indexer Node.js,CodeQL,Playwright E2E – Chromium" \
  bash scripts/configurar-branch-protection.sh
```

(si solo agregas un nombre, usa `EXTRA_CHECKS`; `REQUIRED_CHECKS` reemplaza la
lista completa).

### Dependabot no puede mergear sus PRs

Es esperado: los PRs de Dependabot también requieren CI en verde y review del
CODEOWNER. Ver `CONTRIBUTING.md` → Dependabot.

### El check de CodeQL falla por permisos

El job `codeql` necesita `security-events: write`, que ya está declarado en
`ci.yml`. Si el repo tiene CodeQL avanzado configurado desde la UI, desactívalo
para no duplicar análisis.
