#!/usr/bin/env bash
# =============================================================================
# configurar-branch-protection.sh — Aplica branch protection a `main` (#336)
# =============================================================================
# Requiere `gh` CLI autenticado con permisos de administrador del repo:
#   gh auth login
#
# Uso:
#   bash scripts/configurar-branch-protection.sh             # aplica la regla
#   bash scripts/configurar-branch-protection.sh --dry-run   # muestra el payload
#   bash scripts/configurar-branch-protection.sh --show      # muestra config actual
#
# Variables opcionales:
#   REPO=owner/repo            (default: se infiere del remote `origin`)
#   BRANCH=main
#   ENFORCE_ADMINS=false       (default false: un solo maintainer debe poder
#                               auto-mergear; ver docs/branch-protection.md)
#   REQUIRE_UP_TO_DATE=true    (rama al día con `main` antes de mergear)
#   REQUIRED_CHECKS="A,B,C"    (reemplaza la lista por defecto de checks)
#   EXTRA_CHECKS="Gitleaks"    (agrega checks a la lista por defecto)
#
# Referencia: docs/branch-protection.md
# =============================================================================
set -euo pipefail

BRANCH="${BRANCH:-main}"
ENFORCE_ADMINS="${ENFORCE_ADMINS:-false}"
REQUIRE_UP_TO_DATE="${REQUIRE_UP_TO_DATE:-true}"

# Nombres EXACTOS de los checks (ver docs/branch-protection.md).
# Si se renombra un job en .github/workflows/*.yml hay que actualizar esta lista
# o el check viejo queda como "Expected" y bloquea todos los PRs.
DEFAULT_CHECKS=(
  "Contrato Soroban"
  "Frontend React"
  "Indexer Node.js"
  "CodeQL"
  "Playwright E2E – Chromium"
)

usage() {
  cat <<'TXT'
Uso:
  bash scripts/configurar-branch-protection.sh             # aplica la regla
  bash scripts/configurar-branch-protection.sh --dry-run   # muestra el payload
  bash scripts/configurar-branch-protection.sh --show      # muestra config actual

Variables opcionales:
  REPO=owner/repo            (default: se infiere del remote origin)
  BRANCH=main
  ENFORCE_ADMINS=false       (default false; ver docs/branch-protection.md)
  REQUIRE_UP_TO_DATE=true    (rama al día con main antes de mergear)
  REQUIRED_CHECKS="A,B,C"    (reemplaza la lista por defecto de checks)
  EXTRA_CHECKS="Gitleaks"    (agrega checks a la lista por defecto)
TXT
}

require_gh() {
  if ! command -v gh >/dev/null 2>&1; then
    echo "ERROR: gh CLI no está instalado. Ver https://cli.github.com/" >&2
    exit 1
  fi
  if ! gh auth status >/dev/null 2>&1; then
    echo "ERROR: gh no está autenticado (ejecuta: gh auth login)." >&2
    exit 1
  fi
}

resolve_repo() {
  if [[ -n "${REPO:-}" ]]; then
    echo "$REPO"
    return
  fi
  local url
  url="$(git remote get-url origin 2>/dev/null || true)"
  url="${url%.git}"
  url="${url#git@github.com:}"
  url="${url#https://github.com/}"
  if [[ -z "$url" || "$url" != */* ]]; then
    echo "ERROR: no se pudo inferir el repo desde origin; define REPO=owner/repo." >&2
    exit 1
  fi
  echo "$url"
}

json_list() {
  local first=1 item
  printf '['
  for item in "$@"; do
    if [[ $first -eq 1 ]]; then first=0; else printf ','; fi
    printf '"%s"' "$item"
  done
  printf ']'
}

build_checks() {
  if [[ -n "${REQUIRED_CHECKS:-}" ]]; then
    IFS=',' read -r -a CHECKS <<< "$REQUIRED_CHECKS"
  else
    CHECKS=("${DEFAULT_CHECKS[@]}")
  fi
  if [[ -n "${EXTRA_CHECKS:-}" ]]; then
    IFS=',' read -r -a extra <<< "$EXTRA_CHECKS"
    CHECKS+=("${extra[@]}")
  fi
}

if [[ "${1:-}" == "--help" || "${1:-}" == "-h" ]]; then
  usage
  exit 0
fi

# --dry-run solo imprime el payload: no necesita gh ni permisos.
if [[ "${1:-}" != "--dry-run" ]]; then
  require_gh
fi
TARGET_REPO="$(resolve_repo)"
build_checks

if [[ "${1:-}" == "--show" ]]; then
  echo "Reglas activas por rulesets en $TARGET_REPO@$BRANCH:"
  gh api "repos/$TARGET_REPO/rules/branches/$BRANCH"
  echo
  echo "Branch protection clásica de $TARGET_REPO@$BRANCH:"
  gh api "repos/$TARGET_REPO/branches/$BRANCH/protection" \
    || echo "(no se pudo leer: sin configurar (404) o sin permisos de admin (403))"
  exit 0
fi

payload="$(cat <<JSON
{
  "required_status_checks": {
    "strict": $REQUIRE_UP_TO_DATE,
    "contexts": $(json_list "${CHECKS[@]}")
  },
  "enforce_admins": $ENFORCE_ADMINS,
  "required_pull_request_reviews": {
    "dismiss_stale_reviews": true,
    "require_code_owner_reviews": true,
    "required_approving_review_count": 1,
    "require_last_push_approval": false
  },
  "restrictions": null,
  "required_linear_history": false,
  "allow_force_pushes": false,
  "allow_deletions": false,
  "block_creations": false,
  "required_conversation_resolution": true,
  "lock_branch": false,
  "allow_fork_syncing": false
}
JSON
)"

if [[ "${1:-}" == "--dry-run" ]]; then
  echo "PUT repos/$TARGET_REPO/branches/$BRANCH/protection"
  echo "$payload"
  exit 0
fi

echo "Aplicando branch protection a $TARGET_REPO@$BRANCH..."
echo "$payload" | gh api --method PUT \
  "repos/$TARGET_REPO/branches/$BRANCH/protection" \
  --input - >/dev/null

echo "Listo. Resumen:"
gh api "repos/$TARGET_REPO/branches/$BRANCH/protection" --jq '
  "  checks requeridos: " + ([.required_status_checks.contexts[]] | join(", ")) +
  "\n  rama al día requerida: \(.required_status_checks.strict)" +
  "\n  revisión CODEOWNERS requerida: \(.required_pull_request_reviews.require_code_owner_reviews)" +
  "\n  aprobaciones requeridas: \(.required_pull_request_reviews.required_approving_review_count)" +
  "\n  force push permitido: \(.allow_force_pushes.enabled)" +
  "\n  borrado de rama permitido: \(.allow_deletions.enabled)" +
  "\n  admins incluidos: \(.enforce_admins.enabled)"
'
