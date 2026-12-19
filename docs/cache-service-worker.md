# Estrategia de caché del service worker (PWA)

El service worker del frontend lo genera `vite-plugin-pwa` (Workbox, modo `generateSW`) en `npm run build`. La configuración vive en [`bimex-frontend/vite.config.js`](../bimex-frontend/vite.config.js) y las reglas de caché en runtime en [`bimex-frontend/src/config/cacheServiceWorker.js`](../bimex-frontend/src/config/cacheServiceWorker.js), con tests en `src/test/cacheServiceWorker.test.js` (issue #482).

## Qué se cachea y cómo

| Petición | Estrategia | Caché | Límites |
| --- | --- | --- | --- |
| Build de la app: `**/*.{js,css,html,ico,svg,json,woff2}` de `dist/` más los íconos de `includeAssets` | Precache (se instala con el SW y se versiona por revisión) | precache de Workbox | hasta 4 MiB por archivo de `globPatterns` |
| Navegaciones (rutas de la SPA) | `navigateFallback` → `/index.html` del precache; **excluye `/api/*`** (`navigateFallbackDenylist`) | precache de Workbox | — |
| GET same-origin a `/assets/*` (archivos con hash de Vite que no estén en el precache) | `CacheFirst` | `static-assets-cache` | 64 entradas, 30 días |
| GET same-origin a `/api/*` (proxy del indexer, #338) | `NetworkFirst`, `networkTimeoutSeconds: 5` | `api-read-cache` | 50 entradas, 5 minutos, solo respuestas 200 |
| GET al RPC de Stellar (`VITE_RPC_URL`) | `NetworkFirst`, `networkTimeoutSeconds: 3` | `stellar-rpc-read-cache` | 16 entradas, 5 minutos |
| Todo lo demás | Sin caché en runtime: va directo a la red | — | — |

"Todo lo demás" incluye:

- **SSE**: `/api/sse`, cualquier ruta que termine en `/sse` y cualquier petición con `Accept: text/event-stream`.
- **Peticiones no-GET** (`POST /api/ipfs-upload`, faucet, etc.): Workbox registra las reglas solo para GET.
- Archivos same-origin sin hash que no están en el precache, por ejemplo `sitemap.xml`, `robots.txt` u `og-image.png`, cuando no se piden como navegación (una navegación a esas rutas la responde `navigateFallback`).

## API: `NetworkFirst`

Con red disponible la respuesta siempre se pide a la red. El caché `api-read-cache` solo se usa si la red falla o tarda más de 5 segundos, y una entrada con más de 5 minutos no se sirve: Workbox (`ExpirationPlugin`) compara ese límite con la cabecera `Date` de la respuesta guardada (sin esa cabecera no puede comprobarlo y la da por vigente).

La petición a la red es un `fetch()` normal: el caché HTTP del navegador sigue aplicando el `Cache-Control` que envíe la API.

## Reglas al modificar los matchers

Workbox copia cada `urlPattern` de función a `dist/sw.js` con `Function#toString()`. Un matcher solo puede usar sus argumentos (`{ request, url }`) y los globales del service worker (`self`): no puede usar imports, constantes del módulo ni closures. Los tests reconstruyen cada matcher desde su texto para detectar ese error.

## Migración desde el SW anterior

Hasta #482 una única regla `CacheFirst` guardaba 30 días en `app-shell-cache` cualquier GET same-origin que no resolvieran antes el precache o `navigateFallback`. Ninguna regla actual usa ese nombre, así que el service worker nuevo deja de leerlo en cuanto se activa (`registerType: 'autoUpdate'` + `clientsClaim`). El caché viejo no se borra (`cleanupOutdatedCaches` solo elimina precaches antiguos): queda huérfano en Cache Storage, con un máximo de 64 entradas.

## Verificación manual

Después de `npm run build`, `dist/sw.js` debe contener las tres rutas de runtime (`static-assets-cache`, `api-read-cache`, `stellar-rpc-read-cache`), el `denylist` de `/api/` en `NavigationRoute` y ninguna referencia a `app-shell-cache`.
