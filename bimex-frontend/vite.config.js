import process from 'node:process'
import { defineConfig, loadEnv } from 'vite'
import react from '@vitejs/plugin-react'
import { VitePWA } from 'vite-plugin-pwa'

function escapeRegExp(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

export default defineConfig(async ({ mode }) => {
  const env = loadEnv(mode, '.', '')

  // ─── Análisis de bundle (#486) ───
  // `npm run analyze` (o ANALYZE=1) genera dist/stats.html: treemap con tamaños
  // gzip/brotli del build de producción. El plugin solo se importa en ese caso.
  const pluginsAnalisis = []
  if (process.env.npm_lifecycle_event === 'analyze' || process.env.ANALYZE) {
    const { visualizer } = await import('rollup-plugin-visualizer')
    pluginsAnalisis.push(visualizer({ filename: 'dist/stats.html', gzipSize: true, brotliSize: true }))
  }
  const rpcOrigin = new URL(env.VITE_RPC_URL || 'https://soroban-testnet.stellar.org').origin
  const rpcOriginPattern = new RegExp(`^${escapeRegExp(rpcOrigin)}/`)

  return {
    base: '/',
    plugins: [
      react(),
      VitePWA({
        registerType: 'autoUpdate',
        manifestFilename: 'manifest.json',
        includeAssets: ['favicon.ico', 'favicon.svg', 'icons/icon-192.png', 'icons/icon-512.png'],
        manifest: {
          name: 'Bimex — Crowdfunding de Impacto Social',
          short_name: 'Bimex',
          description: 'Plataforma de crowdfunding de impacto social. Tu capital siempre es recuperable.',
          theme_color: '#0f172a',
          background_color: '#f7f8fa',
          display: 'standalone',
          start_url: '/',
          scope: '/',
          icons: [
            {
              src: '/icons/icon-192.png',
              sizes: '192x192',
              type: 'image/png',
              purpose: 'any maskable',
            },
            {
              src: '/icons/icon-512.png',
              sizes: '512x512',
              type: 'image/png',
              purpose: 'any maskable',
            },
          ],
        },
        workbox: {
          maximumFileSizeToCacheInBytes: 4 * 1024 * 1024,
          cleanupOutdatedCaches: true,
          clientsClaim: true,
          navigateFallback: '/index.html',
          globPatterns: ['**/*.{js,css,html,ico,svg,json}'],
          runtimeCaching: [
            {
              urlPattern: ({ request, url }) => request.method === 'GET' && url.origin === self.location.origin,
              handler: 'CacheFirst',
              options: {
                cacheName: 'app-shell-cache',
                expiration: {
                  maxEntries: 64,
                  maxAgeSeconds: 60 * 60 * 24 * 30,
                },
                cacheableResponse: {
                  statuses: [0, 200],
                },
              },
            },
            {
              urlPattern: rpcOriginPattern,
              handler: 'NetworkFirst',
              options: {
                cacheName: 'stellar-rpc-read-cache',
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
          ],
        },
      }),
      ...pluginsAnalisis,
    ],
    build: {
      rollupOptions: {
        output: {
          manualChunks(id) {
            // Polyfill de Buffer (main.jsx) y helper de preload de Vite: el entry los
            // importa siempre. Si caen dentro de stellar-vendor, ese chunk (~596 KiB gzip)
            // se vuelve dependencia estática de la landing aunque nadie use el SDK (#486).
            if (
              id.includes('node_modules/buffer/') ||
              id.includes('node_modules/base64-js/') ||
              id.includes('node_modules/ieee754/') ||
              id.includes('vite/preload-helper')
            ) {
              return 'polyfills'
            }
            // ~2.2MB raw / ~563KB gzip — changes rarely, high cache value
            if (
              id.includes('node_modules/@stellar/') ||
              id.includes('node_modules/@creit.tech/stellar-wallets-kit') ||
              id.includes('node_modules/passkey-kit')
            ) {
              return 'stellar-vendor'
            }
            // ~190KB raw / ~60KB gzip
            if (
              id.includes('node_modules/react/') ||
              id.includes('node_modules/react-dom/') ||
              id.includes('node_modules/scheduler/')
            ) {
              return 'react-vendor'
            }
          },
        },
      },
    },
    define: {
      global: 'globalThis',
    },
    resolve: {
      dedupe: ['react', 'react-dom'],
      alias: {
        buffer: 'buffer',
      },
    },
    test: {
      environment: 'jsdom',
      globals: true,
      setupFiles: './src/test/setup.js',
      include: ['src/**/*.{test,spec}.{js,jsx,ts,tsx}'],
      coverage: {
        reporter: ['text', 'lcov'],
        thresholds: {
          lines: 55,
          functions: 45,
          branches: 45,
          statements: 50,
        },
      },
    },
  }
})
