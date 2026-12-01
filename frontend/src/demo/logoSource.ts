import { API_BASE } from '@/api/config'
import type { canDrawLogo as appCanDrawLogo } from '@/slots/logoSource'

/**
 * The demo build's logo check, filling the app's slot of the same name. It draws only the demo's own
 * files: a logo from a favicon service would send a request out of the browser, and one the server
 * would serve has no answer in the demo
 */
export const canDrawLogo: typeof appCanDrawLogo = (src) => {
  const url = new URL(src, globalThis.location.origin)
  const apiPath = new URL(API_BASE, globalThis.location.origin).pathname.replace(/\/$/, '')
  return url.origin === globalThis.location.origin && !url.pathname.startsWith(`${apiPath}/`)
}
