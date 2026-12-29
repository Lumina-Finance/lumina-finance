// Builds the app's own frontend as the browser demo's page, from the frontend's own Vite settings,
// with the demo's page code in place of the app's entry. The app's files are used as they are. Run
// through npm run build here, with the Vite the frontend installs
import path from 'node:path'
import type { ConfigEnv, Plugin, UserConfig } from 'vite'
import appConfig from '../frontend/vite.config.ts'

const demoRoot = import.meta.dirname
const frontendRoot = path.resolve(demoRoot, '../frontend')

// The app's entry in index.html. The demo's page swaps it for its own
const APP_ENTRY = '/src/main.tsx'
const DEMO_ENTRY = path.join(demoRoot, 'page/main.tsx')

// Lets the built demo's page load only its own files and send requests only to its own address, so
// nothing it shows comes from elsewhere. The demo's logo check already draws the placeholder tile in
// place of a logo from a favicon service, so the policy only backs that up. A policy set in the page
// binds the page alone: the server's worker answers to none, and keeps to the page's address by
// itself. Inline styles stay allowed, since the charts and the emoji picker set them, and WebAssembly
// runs, since the server's database and Python are built as it
const CONTENT_SECURITY_POLICY =
  "default-src 'self'; script-src 'self' 'wasm-unsafe-eval'; img-src 'self' data: blob:; style-src 'self' 'unsafe-inline'; font-src 'self' data:"

// The packages the demo's page imports that the frontend installs. They are found in the frontend,
// so the page and the app share one copy of each
const SHARED_PACKAGES = [
  'react',
  'react-dom',
  'motion',
  'lucide-react',
  '@fontsource-variable/cormorant-garamond',
  '@fontsource-variable/dm-sans',
  'vitest',
]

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
        if (!html.includes(APP_ENTRY)) throw new Error(`index.html no longer loads ${APP_ENTRY}, so the demo can't replace it`)
        // The development server reaches a file outside its root by /@fs and the file's own path,
        // and the build by its path from the root
        if (context.server) return html.replace(APP_ENTRY, `/@fs${DEMO_ENTRY}`)
        const page = html.replace(APP_ENTRY, `/${path.relative(frontendRoot, DEMO_ENTRY)}`)
        return {
          html: page,
          tags: [{ tag: 'meta', attrs: { 'http-equiv': 'Content-Security-Policy', content: CONTENT_SECURITY_POLICY }, injectTo: 'head-prepend' }],
        }
      },
    },
  }
}

const appAlias = appConfig.resolve?.alias as Record<string, string>

// A plain function rather than through Vite's defineConfig, since the demo installs no Vite of its own
export default ({ mode }: ConfigEnv): UserConfig => ({
  ...appConfig,
  root: frontendRoot,
  plugins: [...(appConfig.plugins ?? []), demoEntry()],
  // The demo answers its API on its own address, whatever server the app's own build points at. The
  // page's tests set the address themselves
  define: mode === 'test' ? undefined : { 'import.meta.env.VITE_API_URL': JSON.stringify('/api') },
  server: { fs: { allow: [frontendRoot, demoRoot] } },
  build: { outDir: path.join(demoRoot, 'dist'), emptyOutDir: true },
  // The server's worker loads Pyodide with import(), and only a module worker can
  worker: { format: 'es' },
  // PGlite finds its WebAssembly beside its own module, and prebundling would move that module
  optimizeDeps: { exclude: ['@electric-sql/pglite'] },
  resolve: {
    // An array, since the first match wins. The app's files name the logo hook without its extension,
    // and so get the demo's, while the demo's names the app's own with its extension. The line under the
    // user's name is the demo's too
    alias: [
      { find: /^@\/hooks\/useUsableLogo$/, replacement: path.join(demoRoot, 'page/logos.ts') },
      { find: /^@\/slots\/userRowLine$/, replacement: path.join(demoRoot, 'page/userRowLine.tsx') },
      { find: '@demo', replacement: path.join(demoRoot, 'page') },
      ...Object.entries(appAlias).map(([find, replacement]) => ({ find, replacement })),
    ],
    dedupe: SHARED_PACKAGES,
  },
  test: {
    ...appConfig.test,
    dir: path.join(demoRoot, 'page/tests'),
    include: ['**/*.test.ts'],
  },
}) as UserConfig
