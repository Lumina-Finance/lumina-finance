import { useSyncExternalStore } from 'react'

function subscribe(onChange: () => void) {
  const observer = new MutationObserver(onChange)
  observer.observe(document.documentElement, { attributes: true, attributeFilter: ['class'] })
  return () => observer.disconnect()
}

/**
 * Tracks the document's `dark` class. `useTheme` sets it from the user's choice or the system's, so
 * anything drawn outside the stylesheet's tokens, such as the emoji picker or a button drawn by a build, follows
 * the active theme
 */
export function useAppDarkMode() {
  return useSyncExternalStore(
    subscribe,
    () => document.documentElement.classList.contains('dark'),
    () => false,
  )
}
