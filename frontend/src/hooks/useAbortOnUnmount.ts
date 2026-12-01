import { useCallback, useEffect, useRef } from 'react'

/**
 * Gives a request that outlives one render a signal that aborts when the component leaves the page
 *
 * A download made of many requests would otherwise keep fetching parts for a page nobody is on. The
 * signal is made while the component is mounted, so it is also fresh after a development remount
 *
 * @returns A function giving the signal to pass to the request
 */
export function useAbortOnUnmount(): () => AbortSignal | undefined {
  const controllerRef = useRef<AbortController | null>(null)
  useEffect(() => {
    const controller = new AbortController()
    controllerRef.current = controller
    return () => controller.abort()
  }, [])
  return useCallback(() => controllerRef.current?.signal, [])
}
