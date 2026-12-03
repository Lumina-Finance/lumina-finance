import type { ShownEmail } from './bridge'

type Listener = (email: ShownEmail) => void
const listeners = new Set<Listener>()
const waiting: ShownEmail[] = []

/** Shows an email the app sent, or keeps it until the notices are on the page */
export function showEmail(email: ShownEmail): void {
  if (listeners.size === 0) waiting.push(email)
  for (const listener of listeners) listener(email)
}

/**
 * Calls the listener with each email the app sends, first with any sent before it listened
 *
 * @returns Stops the listener
 */
export function listenForEmails(listener: Listener): () => void {
  listeners.add(listener)
  for (const email of waiting.splice(0)) listener(email)
  return () => {
    listeners.delete(listener)
  }
}
