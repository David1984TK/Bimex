# Documentación Bimex

Índice completo de la documentación del proyecto.

## 📚 Documentación general

| Documento | Descripción |
|-----------|-------------|
| [FAQ (Español)](faq-es.md) | Preguntas frecuentes en español |
| [FAQ (English)](faq-en.md) | Frequently asked questions |
| [Guía del contribuidor](guia-contribuidor.md) | Cómo apoyar un proyecto como usuario |
| [Contributor guide (English)](guia-contribuidor-en.md) | Cómo apoyar un proyecto como usuario (English version) |
| [Guía del creador de proyecto](guia-creador-proyecto.md) | Cómo lanzar un proyecto en Bimex |
| [Project creator guide (English)](guia-creador-proyecto-en.md) | Cómo lanzar un proyecto en Bimex (English version) |
| [Guía técnica de integración](guia-tecnica-integracion.md) | ABI, CLI, SDK para desarrolladores |
| [Technical integration guide (English)](guia-tecnica-integracion-en.md) | ABI, CLI, SDK para desarrolladores (English version) |
| [API del indexer](api.md) | Referencia de la API REST/SSE del indexer (endpoints públicos, faucet e IPFS) |
| [Estrategia de captación de capital](estrategia-captacion.md) | Segmentos no cripto-nativos (empresas RSE, fundaciones, universidades, comunidades CETES), canal y KPIs (#463) |
| [Decisión: política de retiro anticipado](decision-politica-retiro.md) | Retiro libre e inmediato y política de liquidez para contribuidores |

> **Por qué traducimos estas guías:** el frontend ya incluye un selector de idioma ES/EN y el FAQ existe en ambos idiomas (`faq-es.md` / `faq-en.md`), pero las guías de contribuidor, creador e integración solo estaban en español. Mantener el par ES/EN evita que los usuarios e integradores en inglés tengan que recurrir a una guía en español; cada archivo `-en` replica su versión en español sección por sección.

## 🔐 Seguridad y bug bounty

| Documento | Descripción |
|-----------|-------------|
| [Security Policy / Bug Bounty](../SECURITY.md) | Política de seguridad, programa de recompensas Tier 1 y proceso de divulgación responsable |
| [Threat Model](THREAT-MODEL.md) | Modelo de amenazas, activos, actores y superficie de ataque |
| [Contract Invariants](CONTRACT-INVARIANTS.md) | Invariantes críticos del contrato inteligente |
| [Auditoría externa](AUDITORIA.md) | Reporte de auditoría del contrato y estado de hallazgos (#136) |
| [Alcance de auditoría](AUDIT-SCOPE.md) | Alcance congelado y checklist del SDF Audit Bank |
| [Bug Bounty Tier 2](SECURITY-BOUNTY-TIER2.md) | Decisión de plataforma y presupuesto para el programa post-lanzamiento |
| [Decisión: VITE_PINATA_SECRET](decision-vite-pinata-secret.md) | Auditoría #145 — secret de Pinata solo en el indexer vía `/ipfs-upload` |

## 🚀 Proyecto Piloto (Mainnet)

| Documento | Descripción | Audiencia |
|-----------|-------------|-----------|
| [**RESUMEN EJECUTIVO**](RESUMEN-PROYECTO-PILOTO.md) | **Empieza aquí** - Overview completo | Todos |
| [**Flujo visual**](FLUJO-VISUAL-PILOTO.md) | Diagrama paso a paso del proceso | Todos |
| [**FAQ del piloto**](faq-proyecto-piloto.md) | Preguntas frecuentes específicas | Todos |
| [Guía del proyecto piloto](guia-proyecto-piloto.md) | Proceso completo de onboarding | Equipo Bimex |
| [Checklist ejecutivo](checklist-ejecutivo-piloto.md) | Lista de verificación paso a paso | Project Manager |
| [Tracking del piloto](proyecto-piloto-tracking.md) | Documento vivo para seguimiento | Equipo Bimex |
| [Templates de comunicación](templates-comunicacion-piloto.md) | Emails, posts, anuncios listos | Marketing |
| [Plan de marketing](plan-marketing-piloto.md) | Estrategia de comunicación completa | Marketing |

## 🔧 Runbooks operacionales

| Documento | Descripción |
|-----------|-------------|
| [Runbook: Admin Multi-Sig](runbook-admin-multisig.md) | Operaciones del contrato con firma múltiple (2-of-3) |
| [Runbook: Restore DB](runbook-restore-db.md) | Restauración de base de datos desde backup cifrado en R2 |
| [Runbook: Fallos de dependencias](runbook-dependencias.md) | Procedimientos para los cuatro modos de fallo de dependencias (postmortem 2026-07-14) |
| [Runbook: Disaster Recovery](disaster-recovery.md) | Recuperación de datos del indexer ante pérdida de Supabase |
| [Runbook: Proxy /api en producción](activar-proxy-indexer-produccion.md) | Activar el proxy del indexer en producción — paso pendiente del issue #338 |
| [Runbook: Branch protection en `main`](branch-protection.md) | Regla de protección de `main`: checks de CI requeridos + review de CODEOWNERS (#336) |
| [Migraciones de Supabase](migraciones-supabase.md) | Fuente de verdad del esquema, flujo de migración, rollback y verificación en CI |

## 🧪 Entorno Staging

| Documento | Descripción |
|-----------|-------------|
| [Guía de staging](staging-environment.md) | Estrategia de tres entornos (development, staging, production) y su configuración |
| [Staging quick start](STAGING-QUICK-START.md) | Inicio rápido: desplegar y validar en staging (flujo `feature` → `staging` → `main`) |

## 🛠️ Scripts y herramientas

Ver [scripts/README.md](../scripts/README.md) para documentación de scripts de ayuda.

## 📖 Documentación técnica completa

Ver [DOCUMENTACION.txt](../DOCUMENTACION.txt) en la raíz del proyecto para:
- Arquitectura del sistema
- Smart contract (tipos, funciones, storage)
- Ciclo de vida de proyectos
- Cálculo de yield
- Despliegue en Testnet y Mainnet
- Variables de entorno
- Resumen histórico del changelog (congelado; ver CHANGELOG.md)

## 🎯 Guías rápidas

### Para contribuyentes
1. Lee el [FAQ](faq-es.md)
2. Sigue la [Guía del contribuidor](guia-contribuidor.md)
3. Conecta tu wallet y contribuye

### Para creadores de proyectos
1. Lee el [FAQ](faq-es.md)
2. Sigue la [Guía del creador de proyecto](guia-creador-proyecto.md)
3. Prepara tus documentos y lanza tu proyecto

### Para desarrolladores
1. Lee la [Guía técnica de integración](guia-tecnica-integracion.md)
2. Revisa [DOCUMENTACION.txt](../DOCUMENTACION.txt)
3. Explora el código en [bimex/contracts/bimex/src/](../bimex/contracts/bimex/src/)

### Para el equipo Bimex (proyecto piloto)
1. Lee el [RESUMEN EJECUTIVO](RESUMEN-PROYECTO-PILOTO.md)
2. Abre el [Checklist ejecutivo](checklist-ejecutivo-piloto.md)
3. Sigue el proceso paso a paso

## 🔗 Enlaces útiles

- **Repositorio**: https://github.com/David1984TK/Bimex
- **Frontend (Testnet)**: https://bimex-frontend.vercel.app
- **Stellar Docs**: https://developers.stellar.org
- **Soroban Docs**: https://soroban.stellar.org/docs
- **Freighter Wallet**: https://www.freighter.app

## 📝 Contribuir a la documentación

Si encuentras errores o quieres mejorar la documentación:

1. Abre un issue en GitHub
2. Propón cambios vía pull request
3. Contacta al equipo directamente

## 📅 Última actualización

**Fecha**: 2026-09-28  
**Versión**: 2.0  
**Estado**: Activo (Testnet) | Preparando Mainnet

---

**¿Tienes dudas?** Revisa el [FAQ](faq-es.md) o contacta al equipo.

## Fuente de verdad del changelog

[`CHANGELOG.md`](../CHANGELOG.md) (raíz del repositorio) es la única fuente de verdad del changelog (formato Keep a Changelog). `DOCUMENTACION.txt` es documentación técnica; su sección de changelog es un resumen histórico congelado y no debe actualizarse en paralelo.
