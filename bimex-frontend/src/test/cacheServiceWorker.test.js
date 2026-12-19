import { describe, it, expect } from "vitest";
import {
  crearRuntimeCaching,
  DENYLIST_NAVEGACION,
  esAssetVersionado,
  esPeticionApi,
} from "../config/cacheServiceWorker";

const ORIGEN = "https://bimex.example";
const RPC = /^https:\/\/soroban-testnet\.stellar\.org\//;

const reglas = crearRuntimeCaching({ rpcOriginPattern: RPC });

// Workbox (generateSW) pega cada matcher en dist/sw.js con Function#toString().
// Se reconstruye igual aquí: si un matcher usara un import, una constante del
// módulo o un closure, fallaría con ReferenceError como fallaría en el SW real.
function comoEnElServiceWorker(fn) {
  return new Function("self", `return (${fn.toString()})`)({ location: { origin: ORIGEN } });
}

function peticion(ruta, { method = "GET", accept, destination = "" } = {}) {
  const url = new URL(ruta, ORIGEN);
  const headers = new Headers(accept ? { accept } : {});
  return { url, request: { method, headers, destination, url: url.href } };
}

// Solo las reglas de runtimeCaching (en el SW real el precache y el
// navigateFallback van antes). Como el router de Workbox: cada regla atiende un
// método (GET por defecto) y gana la primera que coincide; sin coincidencia la
// petición va a la red sin pasar por ningún caché de runtime.
function reglaPara(ruta, opciones) {
  const { url, request } = peticion(ruta, opciones);
  return reglas.find(({ urlPattern, method = "GET" }) =>
    method === request.method &&
    (typeof urlPattern === "function"
      ? comoEnElServiceWorker(urlPattern)({ url, request })
      : urlPattern.test(url.href))
  );
}

describe("estrategia de caché del service worker (#482)", () => {
  it("asset con hash → CacheFirst", () => {
    const regla = reglaPara("/assets/index-D6uHcaHw.js", { destination: "script" });
    expect(regla.handler).toBe("CacheFirst");
    expect(regla.options.cacheName).toBe("static-assets-cache");
    expect(reglaPara("/assets/index-xa9SFABL.css", { destination: "style" })).toBe(regla);
    // Fuera de globPatterns (no entra al precache): depende de esta regla.
    expect(reglaPara("/assets/portada-Bq3kZ0aP.png", { destination: "image" })).toBe(regla);
  });

  it("/api/proyectos → regla de API: NetworkFirst con TTL de minutos", () => {
    const regla = reglaPara("/api/proyectos");
    expect(regla.handler).toBe("NetworkFirst");
    expect(regla.options.cacheName).toBe("api-read-cache");
    expect(regla.options.networkTimeoutSeconds).toBeGreaterThan(0);
    expect(regla.options.expiration.maxAgeSeconds).toBeLessThanOrEqual(60 * 5);
    expect(regla.options.expiration.maxEntries).toBeLessThanOrEqual(50);
    expect(regla.options.cacheableResponse.statuses).toEqual([200]);
    expect(reglaPara("/api/yield/historico?dias=30")).toBe(regla);
    expect(reglaPara("/api/proyectos/1/aportaciones")).toBe(regla);
  });

  it("el SSE no pasa por ninguna regla de caché", () => {
    expect(reglaPara("/api/sse", { accept: "text/event-stream" })).toBeUndefined();
    expect(reglaPara("/api/sse")).toBeUndefined();
    expect(reglaPara("/sse", { accept: "text/event-stream" })).toBeUndefined();
    expect(reglaPara("/api/eventos", { accept: "text/event-stream" })).toBeUndefined();
    expect(reglaPara("/api/eventos", { accept: "Text/Event-Stream" })).toBeUndefined();
  });

  it("las peticiones no-GET no se cachean", () => {
    expect(reglaPara("/api/ipfs-upload", { method: "POST" })).toBeUndefined();
    const { url, request } = peticion("/api/proyectos", { method: "POST" });
    expect(esPeticionApi({ url, request })).toBe(false);
    const asset = peticion("/assets/index-D6uHcaHw.js", { method: "HEAD" });
    expect(esAssetVersionado(asset)).toBe(false);
  });

  it("el resto de GET same-origin ya no se cachea en runtime", () => {
    for (const ruta of ["/sitemap.xml", "/robots.txt", "/og-image.png", "/.well-known/security.txt"]) {
      expect(reglaPara(ruta), ruta).toBeUndefined();
    }
  });

  it("ninguna regla CacheFirst alcanza a /api/ ni a otros orígenes", () => {
    expect(reglaPara("/api/og?id=1", { destination: "image" }).handler).toBe("NetworkFirst");
    expect(reglaPara("/api/assets/logo.png", { destination: "image" }).handler).toBe("NetworkFirst");
    expect(reglaPara("https://cdn.example/assets/index-D6uHcaHw.js")).toBeUndefined();
    expect(reglaPara("https://indexer.example/api/proyectos")).toBeUndefined();
  });

  it("conserva la regla NetworkFirst del RPC de Stellar", () => {
    const regla = reglaPara("https://soroban-testnet.stellar.org/");
    expect(regla.handler).toBe("NetworkFirst");
    expect(regla.options.cacheName).toBe("stellar-rpc-read-cache");
  });

  it("no reutiliza el caché 'app-shell-cache' del service worker anterior", () => {
    expect(reglas.map(r => r.options.cacheName)).not.toContain("app-shell-cache");
  });

  it("navigateFallback no intercepta rutas /api/*", () => {
    const denegada = ruta => DENYLIST_NAVEGACION.some(re => re.test(ruta));
    expect(denegada("/api/proyectos/1")).toBe(true);
    expect(denegada("/api/og?id=1")).toBe(true);
    expect(denegada("/proyecto/1")).toBe(false);
    expect(denegada("/apiario")).toBe(false);
  });
});
