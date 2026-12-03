import { API_BASE } from '@/api/config'
// The app's own hook. The demo's build points the app's name for it, without the extension, at this
// file, so this file names it with the extension
import { useUsableLogo as useAppUsableLogo } from '@/hooks/useUsableLogo.ts'

/**
 * Whether the demo draws a logo. It draws only the page's own files: a logo from a favicon service
 * would send a request out of the browser, and one the server would serve has no answer in the demo
 */
export function canDrawLogo(src: string): boolean {
  const url = new URL(src, globalThis.location.origin)
  const apiPath = new URL(API_BASE, globalThis.location.origin).pathname.replace(/\/$/, '')
  return url.origin === globalThis.location.origin && !url.pathname.startsWith(`${apiPath}/`)
}

/**
 * The app's logo hook, handed no logo where the demo draws none, so each refused logo shows the
 * placeholder tile the app draws for a logo with no address
 */
export function useUsableLogo(src: string | null | undefined) {
  return useAppUsableLogo(src && canDrawLogo(src) ? src : null)
}
