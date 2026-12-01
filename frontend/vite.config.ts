import { defineConfig } from 'vitest/config'
import react from '@vitejs/plugin-react'
import path from 'path'
import type { Alias, Plugin } from 'vite'

// A released server answers the API under /api beside the app. A dev instance serves it on its
// own port, so the same path is relayed there, letting the native apps reach a dev instance at the
// address they'd use for a released server
const apiTarget = process.env.VITE_API_URL
const apiProxy = apiTarget
  ? { '/api': { target: apiTarget, rewrite: (path: string) => path.replace(/^\/api/, '') } }
  : undefined

// The mode `npm run build:demo` builds in: the app's own screens, answered by the app's server running
// in the page, into a folder of static files any web server can host
const DEMO_MODE = 'demo'

// The app's entry in index.html. The demo build swaps it for its own
const APP_ENTRY = '/src/main.tsx'
const DEMO_ENTRY = '/src/demo/main.tsx'

// Lets the built demo's page load only its own files and send requests only to its own address, so
// nothing it shows comes from elsewhere. Its logo check already draws the placeholder tile in place of
// a logo from a favicon service, so the policy only backs that up. A policy set in the page binds the
// page alone: the server's worker answers to none, and keeps to the page's address by itself. Inline styles stay allowed, since the
// charts and the emoji picker set them, and WebAssembly runs, since the server's database and Python are
// built as it
const DEMO_CONTENT_SECURITY_POLICY =
  "default-src 'self'; script-src 'self' 'wasm-unsafe-eval'; img-src 'self' data: blob:; style-src 'self' 'unsafe-inline'; font-src 'self' data:"

/**
 * Starts the page from the demo's entry, and in the built demo adds its content security policy
 */
function demoEntry(): Plugin {
  return {
    name: 'lumina-demo-entry',
    transformIndexHtml: {
      // Before the build bundles the entry and renames it
      order: 'pre',
      handler(html, context) {
        if (!html.includes(APP_ENTRY))
          throw new Error(`index.html no longer loads ${APP_ENTRY}, so the demo can't replace it`)
        const page = html.replace(APP_ENTRY, DEMO_ENTRY)

        // The development server injects inline scripts the policy would block
        if (context.server) return page
        return {
          html: page,
          tags: [
            {
              tag: 'meta',
              attrs: { 'http-equiv': 'Content-Security-Policy', content: DEMO_CONTENT_SECURITY_POLICY },
              injectTo: 'head-prepend',
            },
          ],
        }
      },
    },
  }
}

// https://vite.dev/config/
export default defineConfig(({ mode }) => {
  const isDemo = mode === DEMO_MODE

  // An array, since the first match wins and the demo's own slot has to come before '@'
  const alias: Alias[] = [
    ...(isDemo
      ? [{ find: '@/slots/logoSource', replacement: path.resolve(__dirname, 'src/demo/logoSource.ts') }]
      : []),
    { find: '@', replacement: path.resolve(__dirname, 'src') },
    // Lets tests in different folders share a helper, since a relative import can't leave its folder
    { find: '@tests', replacement: path.resolve(__dirname, 'tests') },
  ]

  return {
    plugins: isDemo ? [react(), demoEntry()] : [react()],
    // The demo answers its API on its own address, whatever server the app's own build points at
    define: isDemo ? { 'import.meta.env.VITE_API_URL': JSON.stringify('/api') } : undefined,
    server: {
      host: '0.0.0.0',
      proxy: isDemo ? undefined : apiProxy,
    },
    build: isDemo ? { outDir: 'dist-demo' } : undefined,
    // The server's worker loads Pyodide with import(), and only a module worker can
    worker: { format: 'es' },
    // PGlite finds its WebAssembly beside its own module, and prebundling would move that module
    optimizeDeps: { exclude: ['@electric-sql/pglite'] },
    resolve: { alias },
    test: {
      setupFiles: ['./tests/setup.ts'],
    },
  }
})
