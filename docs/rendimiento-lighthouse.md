# Presupuesto de rendimiento del frontend

Lighthouse CI audita la build de producción servida localmente en tres rutas: landing (`/`), detalle de proyecto (`/proyectos/1`) y transparencia (`/transparencia`). Cada URL se ejecuta tres veces en perfil móvil (390 × 844, throttling móvil predeterminado de Lighthouse); las aserciones se aplican al resultado mediano.

La build `lhci` usa un proyecto local de fixture para que las dos páginas on-chain sean reproducibles y no dependan de Stellar. No registra el service worker, así que las mediciones corresponden a una primera visita. La build normal no incluye el fixture y conserva el registro del service worker.

## Presupuestos

| Métrica | Límite | Comportamiento |
| --- | ---: | --- |
| Lighthouse Performance | ≥ 0.75 | Advertencia CI |
| LCP | < 2.5 s | Advertencia CI |
| CLS | < 0.1 | Advertencia CI |
| TBT | < 300 ms | Advertencia CI |

Los valores se versionan en [`lighthouserc.json`](../bimex-frontend/lighthouserc.json). Se mantienen como advertencias hasta corregir las excepciones del baseline; los reportes HTML/JSON de cada corrida se suben como artifact `lighthouse-ci-reports`.

### Excepciones del baseline móvil

- La landing alcanza el LCP objetivo, pero queda por debajo del score/tamaño de TBT por el trabajo de arranque de React; los contadores no críticos ahora se difieren y la wallet se descarga solo al conectarse.
- Detalle y transparencia requieren consultas reales al contrato. La medición identifica el chunk `stellar-vendor` (≈626 KiB gzip) como coste principal; cargarlo elimina el placeholder tardío, pero deja LCP/TBT por encima de los objetivos. Este coste requiere separar el cliente on-chain/bundle de Stellar, coordinado con #486.
- Los reportes identifican `main#contenido-principal` como el elemento afectado por CLS. La landing y las páginas de datos aún superan el límite en el perfil simulado, por lo que CLS también permanece en advertencia mientras se estabiliza la carga de contenido.

## Resultados

La referencia anterior no estaba instrumentada: no existen resultados históricos comparables de Lighthouse para estas rutas. Las medianas de la primera corrida local con la build optimizada se registran abajo; CI repetirá tres corridas por página y conservará sus reportes como artifact.

| Página | Antes (LCP / CLS / TBT / score) | Después (LCP / CLS / TBT / score) |
| --- | --- | --- |
| Landing `/` | Sin medición automatizada | 0.78 s / 0.202 / 1,103 ms / 0.67 |
| Proyecto `/proyectos/1` | Sin medición automatizada | 6.83 s / 0.934 / 1,273 ms / 0.28 |
| Transparencia `/transparencia` | Sin medición automatizada | 7.09 s / 0.189 / 1,257 ms / 0.43 |

Las cifras de la columna «Después» son medianas de tres corridas locales (LCP / CLS / TBT / Performance). No había baseline previo de Lighthouse. Las excepciones siguen activas y se muestran como advertencias hasta corregir el coste de JavaScript/on-chain y el CLS; no se presentan como cumplimiento de los objetivos.
