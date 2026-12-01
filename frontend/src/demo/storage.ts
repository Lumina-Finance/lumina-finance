import { SESSION_KEY } from '@/api/auth/session'

/**
 * A browser store kept in memory, so whatever the app saves lasts only as long as the page
 */
class MemoryStorage implements Storage {
  private readonly values = new Map<string, string>()

  get length(): number {
    return this.values.size
  }

  clear(): void {
    this.values.clear()
  }

  getItem(key: string): string | null {
    return this.values.get(key) ?? null
  }

  key(index: number): string | null {
    return [...this.values.keys()][index] ?? null
  }

  removeItem(key: string): void {
    this.values.delete(key)
  }

  setItem(key: string, value: string): void {
    this.values.set(key, String(value))
  }
}

/**
 * Gives the page stores that forget everything when it closes or reloads, holding at first only the
 * mark of a signed-in session, so the app opens signed in as the demo user
 */
export function installMemoryStorage(userId: string): void {
  const local = new MemoryStorage()
  local.setItem(SESSION_KEY, userId)
  Object.defineProperty(window, 'localStorage', { configurable: true, value: local })
  Object.defineProperty(window, 'sessionStorage', { configurable: true, value: new MemoryStorage() })
}
