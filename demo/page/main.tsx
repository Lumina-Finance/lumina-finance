import { createRoot } from 'react-dom/client'
import '@fontsource-variable/cormorant-garamond/wght.css'
import '@fontsource-variable/dm-sans/wght.css'
import '@/styles/tailwind.css'
import { API_BASE } from '@/api/config'
import type { AuthResponse } from '@/api/auth/types'
import { installServerApi, startServer } from './bridge'
import { clockOffsetFor, pinClock } from './clock'
import { EmailNotices } from './EmailNotices'
import { showEmail } from './emails'
import { DemoLoadingScreen, type LoadingStep } from './LoadingScreen'
import type { RuntimeManifest } from './protocol'
import { installMemoryStorage, markSignedIn } from './storage'

// The demo's entry, in place of the app's own. It starts the app's server in a worker, signs in as
// the demo user, then starts the app as it always does. The clock and the browser's stores are
// replaced before the app's modules load, since some of them read the clock or the stores as they load

// The demo user the seed creates
const DEMO_EMAIL = 'demo@example.com'
const DEMO_PASSWORD = 'password'

const runtimeUrl = new URL(`${import.meta.env.BASE_URL}runtime/`, location.origin).href

installMemoryStorage()

// The app sets the theme once it starts, and until then the screen follows the device's
const prefersDark = matchMedia('(prefers-color-scheme: dark)').matches
document.documentElement.classList.toggle('dark', prefersDark)
document.documentElement.style.colorScheme = prefersDark ? 'dark' : 'light'

const root = createRoot(document.getElementById('root')!)
const show = (step: LoadingStep, failed = false) => root.render(<DemoLoadingScreen step={step} failed={failed} />)
let step: LoadingStep = 'database'
show(step)

try {
  const manifest = (await (await fetch(`${runtimeUrl}manifest.json`)).json()) as RuntimeManifest
  const clockOffsetMs = clockOffsetFor(manifest.day)
  pinClock(clockOffsetMs)

  const server = startServer(clockOffsetMs, runtimeUrl, {
    onStep: (next) => show((step = next)),
    onEmail: showEmail,
  })
  installServerApi(server)
  await server.ready

  show((step = 'signing-in'))
  const signIn = await fetch(`${API_BASE}/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: DEMO_EMAIL, password: DEMO_PASSWORD }),
  })
  if (!signIn.ok) throw new Error(`Signing in as the demo user failed (${signIn.status})`)
  markSignedIn(((await signIn.json()) as AuthResponse).user.id)
} catch (error) {
  // The screen gives the visitor the reason in their words, and the error stays in the console
  show(step, true)
  throw error
}

const notices = document.createElement('div')
document.body.append(notices)
createRoot(notices).render(<EmailNotices />)

// The screen shows its last step in full before the app takes its place
await new Promise<void>((resolve) => root.render(<DemoLoadingScreen step={step} onFinished={resolve} />))
root.unmount()
await import('@/main')
