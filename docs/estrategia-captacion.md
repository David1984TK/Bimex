# Estrategia de captación de capital (#463)

> Plan de adquisición de contribuyentes y aliados para segmentos no cripto-nativos:
> empresas RSE/ESG, fundaciones y OSC, universidades y comunidades de ahorro/CETES.
> Complementa `docs/plan-marketing-piloto.md` (comunicación del piloto) y
> `docs/plan-alianzas.md` (selección y onboarding de proyectos).

## 1. Resumen ejecutivo

Hoy Bimex se comunica con un lenguaje cripto-nativo (wallet, yield, on-chain, APY)
y su landing asume que quien llega ya sabe qué es Freighter. Eso deja fuera a los
segmentos con mayor capacidad de capital y de convocatoria en México:

- **Empresas con presupuesto RSE/ESG** que buscan impacto medible sin donar capital
  a fondo perdido.
- **Fundaciones, OSC y cooperativas** que necesitan financiamiento sin deuda ni
  dilución para sus proyectos.
- **Universidades y centros de investigación** con proyectos de impacto y comunidad
  estudiantil para movilizar.
- **Comunidades de ahorro y CETES** que ya confían en instrumentos de deuda
  mexicana y buscan rendimiento sin bloquear su capital.

**Segmento prioritario para el primer ciclo: empresas RSE/ESG y fundaciones
empresariales.** Es el que combina mayor ticket potencial, ciclo de venta acotado
(una sola área de sostenibilidad decide un piloto) y mejor encaje con la propuesta
de valor de Bimex: el capital se recupera y solo el rendimiento financia el
proyecto, lo que convierte un presupuesto de RSE en un fondo rotatorio de impacto.
Por eso el primer cambio de copy/CTA de la landing (sección 8) está dirigido a
este segmento.

## 2. Segmentos, canal y KPI

| # | Segmento | Dolor / objeción principal | Propuesta de valor Bimex | Canal principal | Canales secundarios | CTA | KPI principal (90 días) | KPIs secundarios |
|---|---|---|---|---|---|---|---|---|
| 1 | **Empresas RSE/ESG y fundaciones empresariales** (PRIORIDAD 1) | "Donar capital es de un solo uso y difícil de reportar" | Capital recuperable al cierre; el rendimiento financia el proyecto; evidencia on-chain e IPFS para memoria anual/ESG | LinkedIn + prospección por correo a áreas de sostenibilidad/RSE (lista de 50 cuentas) | Alianzas con consultoras ESG, cámaras (COPARMEX/CANACINTRA), eventos de sostenibilidad | "Hablar con el equipo de alianzas" (`mailto:alianzas@bimex.app`) | **5 reuniones calificadas/mes** y **2 acuerdos de capital o patrocinio por trimestre** | Costo por reunión calificada; ticket promedio comprometido (MXNe); TVL institucional; tasa de renovación a un segundo proyecto |
| 2 | **Fundaciones, OSC y cooperativas** (creadores de proyecto) | Sin acceso a crédito bancario; procesos de donataria largos | Financiamiento sin deuda ni dilución; onboarding guiado (ver `plan-alianzas.md`) | Convocatorias y red de incubadoras (Sistema B, Ashoka, fundaciones locales) | Referidos de aliados, LinkedIn, webinars | "Postula tu proyecto" (formulario/contacto) | **3 proyectos en pipeline calificado/mes** | Tiempo de onboarding ≤ 21 días; ≥ 80% de proyectos que alcanzan meta; reportes de hitos entregados a tiempo |
| 3 | **Universidades y centros de investigación** | Presupuestos de vinculación limitados; poca conexión con estudiantes | Proyectos de investigación/impacto financiados con rendimiento; comunidad estudiantil como contribuyente | Oficinas de vinculación/emprendimiento y coordinaciones de sostenibilidad | Hackatones y ferias estudiantiles, profesores impulsores, newsletter universitaria | "Proponer proyecto universitario" / charla informativa | **2 convenios o cartas de intención/trimestre** y **1 proyecto universitario en pipeline** | Contribuyentes nuevos por campus; asistencia a charlas; proyectos postulados por periodo |
| 4 | **Comunidades de ahorro y CETES** (no cripto-nativos) | "No sé de cripto, tengo miedo de perder mi dinero" | Rendimiento de referencia CETES (~9.45%) + AMM; capital retirable; sin KYC/AML formal; educación guiada | Contenido educativo (blog/newsletter) y comunidades de finanzas personales/CETES | Webinars, WhatsApp/Telegram, referidos, SEO | "Aprende cómo funciona" + "Conecta tu wallet" | **Tasa de conversión landing → wallet conectada ≥ 8%** | CPL del canal; contribuyentes nuevos/mes; % que completa primer depósito; tasa de retiro antes de cierre |

> **Nota de priorización:** los cuatro segmentos tienen retención y KPIs definidos;
> el 1 es el foco del trimestre. Los segmentos 2–4 se atienden con contenido y
> referidos mientras se valida el ciclo de venta institucional.

## 3. Por qué empresas RSE/ESG es el segmento #1

Matriz de decisión (1 = peor, 5 = mejor):

| Criterio | Empresas RSE/ESG | Fundaciones/OSC | Universidades | Comunidades CETES |
|---|---|---|---|---|
| Ticket potencial | **5** | 2 | 3 | 2 |
| Encaje con "capital recuperable" | **5** | 4 | 4 | 5 |
| Facilidad de reportar impacto (ESG) | **5** | 3 | 4 | 1 |
| Velocidad de decisión | **4** | 2 | 2 | 4 |
| Esfuerzo operativo por cuenta | 3 | 4 | 3 | **1** |
| **Total** | **22** | 15 | 16 | 13 |

Lectura:

- Una empresa RSE puede colocar capital en MXNe, recuperarlo al cierre y usar el
  rendimiento como financiamiento del proyecto. Eso resuelve su objeción de
  "presupuesto de un solo uso" y le da un reporte verificable.
- Además, la empresa puede actuar como creadora de proyecto y pagar por revisión
  prioritaria o un listado destacado (Mecanismo C en `docs/modelo-sostenibilidad.md`,
  propuesto y aún no implementado), lo que abre dos vías de ingreso/alianza en la misma
  cuenta.
- El ciclo de compra es más corto que en fundaciones (que suelen depender de
  comités o donatarias) y el ticket es mayor que en comunidades de ahorro.

## 4. Mensajes y manejo de objeciones

### Segmento 1 — Empresas RSE/ESG

- **Mensaje principal:** "Financia impacto social con el rendimiento de tu capital,
  sin donarlo."
- **Pruebas:** capital recuperable al cierre, documentos en IPFS con hash en
  contrato, trazabilidad on-chain, reporte de hitos por proyecto.
- **Objeciones:**
  - *"¿Es una criptomoneda volátil?"* → Se opera con MXNe (stablecoin 1:1 al peso)
    y el contrato es auditable. No hay exposición a la volatilidad de una cripto, pero sí
    riesgos del emisor, del protocolo y del AMM; no prometer "sin riesgo".
  - *"¿Y si el proyecto falla?"* → El capital queda en el contrato y cada contribuyente
    lo retira firmando con su wallet (`retirar_principal`); no se devuelve solo. No es una
    garantía: existen riesgos de protocolo y de liquidación (ver `marco-legal-mexico.md`).
  - *"¿Cómo lo reporto en sostenibilidad?"* → Certificado de impacto + historial
    on-chain + documentos del proyecto para anexar a la memoria anual.
- **Oferta de entrada:** sesión de 30 minutos + piloto con un proyecto y monto
  acotado; opción de cofinanciar con colaboradores (matching).

### Segmento 2 — Fundaciones y OSC

- **Mensaje:** "Capital para tu proyecto sin deuda ni dilución."
- **Prueba:** checklist de onboarding y pipeline de `docs/plan-alianzas.md`.
- **Objeción:** "no tenemos wallet" → acompañamiento técnico en la fase 2 del
  onboarding (cuenta Stellar, trustline MXNe, IPFS).

### Segmento 3 — Universidades

- **Mensaje:** "Convierte tu proyecto de investigación o extensión en un proyecto
  financiado por la comunidad."
- **Prueba:** casos de éxito académicos y certificado de impacto para estudiantes.
- **Objeción:** presupuesto/permisos → convenio de colaboración y proyecto piloto
  acotado a una facultad.

### Segmento 4 — Comunidades CETES/ahorro

- **Mensaje:** "Tu ahorro en CETES, ahora también financia proyectos sociales."
- **Prueba:** tasa CETES en vivo, retiro libre, sin KYC/AML formal.
- **Objeción:** "no sé de cripto" → guía paso a paso de Freighter y simulador de
  impacto antes de conectar.

## 5. Funnel y definición de KPIs

Funnel común: **Impresión → Visita segmentada (UTM) → CTA → Lead/Reunión →
Contribución o acuerdo → Retención (segundo proyecto/renovación)**.

- **Reunión calificada (segmento 1):** organización con presupuesto RSE/ESG o de
  alianzas y un proyecto o causa identificada, tras llamada de 30 min.
- **Lead (segmento 1):** respuesta por correo/landing con empresa, rol y monto
  estimado; se registra en la hoja de pipeline (CRM ligero).
- **Proyecto en pipeline calificado (segmentos 2–3):** cumple el perfil de
  `plan-alianzas.md` y tiene responsable técnico asignado.
- **Conversión landing → wallet (segmento 4):** sesiones con evento de conexión
  exitosa / sesiones con visita a la landing segmentada.
- **TVL institucional:** MXNe aportados por organizaciones del segmento 1.

Fuentes de datos: medición de la landing (UTM + eventos de conexión), hoja de
pipeline de alianzas (reuniones, acuerdos, tickets) y datos on-chain del indexer
(aportaciones). Revisión semanal de pipeline y mensual de KPIs.

## 6. Instrumentación y UTM

Nomenclatura sugerida: `utm_source` (linkedin, email, evento, universidad,
newsletter), `utm_medium` (social, outbound, referral, content), `utm_campaign`
(`rse-esg-2026q1`, `osc-pipeline`, `uni-convenios`, `cetes-ahorro`).

Métricas mínimas a instrumentar en la landing:

- Clic en CTA de alianzas institucionales (`alianzas_institucionales_click`).
- Clic en "Conectar wallet" (evento ya existente de conexión).
- Scroll/sección vista de "Para empresas, fundaciones y universidades".
- Envío de formulario/contacto por correo (registro manual en pipeline).

## 7. Plan de 90 días

| Fase | Semanas | Acciones | Entregable / KPI |
|---|---|---|---|
| Fundación | 1–2 | Publicar landing con sección y CTA de alianzas; lista de 50 empresas RSE; plantilla de correo y one-pager | Landing actualizada; lista priorizada |
| Outbound y comunidad | 3–6 | 2 secuencias de correo/semana + 3 publicaciones LinkedIn/semana; 2 webinars con comunidades CETES; contacto con 5 universidades | 5 reuniones calificadas/mes; 2 convenios universitarios en curso |
| Pilotos | 7–10 | Cerrar 1–2 pilotos institucionales; onboarding de 1 proyecto de fundación/OSC | 1 acuerdo firmado; 1 proyecto en pipeline calificado |
| Reporte y ajuste | 11–12 | Documentar caso de éxito, reportar KPIs y ajustar mensajes/segmentos | Informe trimestral; siguiente iteración de copy |

## 8. Cambios de copy/CTA en la landing (entregable de este issue)

Dirigidos al segmento prioritario (empresas RSE/ESG y fundaciones):

- Nueva sección **"Para empresas, fundaciones y universidades"** en
  `bimex-frontend/src/App.jsx` (`#alianzas-institucionales`) con:
  - Titular: "Financia impacto social sin donar tu capital".
  - Tres beneficios: presupuesto recuperable, impacto verificable (IPFS/on-chain),
    acompañamiento sin experiencia previa en cripto.
  - CTA principal: **"Hablar con el equipo de alianzas"**
    (`mailto:alianzas@bimex.app`).
- Enlace secundario en el hero: **"¿Representas a una empresa o fundación? →"**
  que lleva a la sección.
- Textos en `bimex-frontend/src/i18n/es.json` y `en.json` bajo
  `landing.alianzas` (ES/EN, sin strings hardcodeados).

## 9. Riesgos y mitigaciones

- **Confusión regulatoria/promesa de rendimiento:** mantener el lenguaje de
  "rendimiento de referencia CETES/AMM" y "capital recuperable al cierre", sin
  garantizar tasas; remitir a términos y avisos legales.
- **Dependencia de una sola cuenta grande:** diversificar con 2–3 empresas y
  mantener el pipeline de fundaciones/universidades activo.
- **Fricción de wallet en segmentos no cripto:** ofrecer sesión de configuración
  guiada y guías paso a paso; medir la caída en el funnel.
- **Capacidad operativa:** limitar pilotos simultáneos y reutilizar el checklist
  de onboarding de `plan-alianzas.md`.

---

**Última actualización:** 2026-12-21
**Responsable:** Equipo de Crecimiento y Alianzas Bimex
