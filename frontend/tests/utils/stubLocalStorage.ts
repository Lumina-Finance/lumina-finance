import { vi } from 'vitest'

/**
 * Stands in for the page's local storage, since vitest runs without a DOM, and returns what it holds
 * as a map so a test can read or seed it. Undo it with `vi.unstubAllGlobals()`
 */
export function stubLocalStorage(): Map<string, string> {
  const items = new Map<string, string>()
  const localStorage = {
    getItem: (key: string) => items.get(key) ?? null,
    setItem: (key: string, value: string) => {
      items.set(key, value)
    },
    removeItem: (key: string) => {
      items.delete(key)
    },
  }
  vi.stubGlobal('window', { localStorage })
  return items
}
