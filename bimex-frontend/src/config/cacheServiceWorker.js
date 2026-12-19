/**
 * Estrategia de caché en runtime del service worker (issue #482).
 *
 * `vite.config.js` pasa estas reglas a Workbox (`generateSW`), que copia cada
 * `urlPattern` de función a `dist/sw.js` con `Function#toString()`. Por eso
 * los matchers deben ser autocontenidos: solo pueden usar sus argumentos y los
 * globales del service worker (`self`), nunca imports, constantes de este
 * módulo ni closures.
 *
 * Workbox registra cada regla solo para GET y después del precache y del
 * `navigateFallback`; lo que no coincide con ninguna (SSE, POST, sitemap.xml,
 * robots.txt...) va directo a la red, sin caché en runtime.
 */

// ─── Matchers ───

/** Assets con hash en el nombre que emite Vite (`/assets/index-D6uHcaHw.js`). */
export const esAssetVersionado = ({ request, url }) =>
  request.method === "GET" &&
  url.origin === self.location.origin &&
  url.pathname.startsWith("/assets/");

/** Lecturas de la API same-origin (proxy `/api/*` del indexer), sin el SSE. */
export const esPeticionApi = ({ request, url }) =>
  request.method === "GET" &&
  url.origin === self.location.origin &&
  url.pathname.startsWith("/api/") &&
  !/\/sse\/?$/.test(url.pathname) &&
  !(request.headers.get("accept") || "").toLowerCase().includes("text/event-stream");

// ─── Configuración de Workbox ───

/** `navigateFallback` (/index.html) no debe responder navegaciones a `/api/*`. */
export const DENYLIST_NAVEGACION = [/^\/api\//];

export function crearRuntimeCaching({ rpcOriginPattern }) {
  return [
    {
      urlPattern: esAssetVersionado,
      handler: "CacheFirst",
      options: {
        // Nombre nuevo: el SW deja de leer el 'app-shell-cache' anterior.
        cacheName: "static-assets-cache",
        expiration: {
          maxEntries: 64,
          maxAgeSeconds: 60 * 60 * 24 * 30,
        },
        cacheableResponse: {
          statuses: [200],
        },
      },
    },
    {
      urlPattern: esPeticionApi,
      handler: "NetworkFirst",
      options: {
        cacheName: "api-read-cache",
        networkTimeoutSeconds: 5,
        expiration: {
          maxEntries: 50,
          maxAgeSeconds: 60 * 5,
        },
        cacheableResponse: {
          statuses: [200],
        },
      },
    },
    {
      urlPattern: rpcOriginPattern,
      handler: "NetworkFirst",
      options: {
        cacheName: "stellar-rpc-read-cache",
        networkTimeoutSeconds: 3,
        expiration: {
          maxEntries: 16,
          maxAgeSeconds: 60 * 5,
        },
        cacheableResponse: {
          statuses: [0, 200],
        },
      },
    },
  ];
}
