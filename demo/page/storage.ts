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
 * Gives the page stores that forget everything when it closes or reloads
 */
export function installMemoryStorage(): void {
  Object.defineProperty(window, 'localStorage', { configurable: true, value: new MemoryStorage() })
  Object.defineProperty(window, 'sessionStorage', { configurable: true, value: new MemoryStorage() })
}

/**
 * Marks the page as holding the demo user's session, so the app opens signed in and renews the
 * session the server's sign-in started
 */
export function markSignedIn(userId: string): void {
  localStorage.setItem(SESSION_KEY, userId)
}
