/**
 * Wraps a component in what `useReadOnlyReason` reads, so a control that holds itself back while the
 * user may only read their data can be rendered to markup in either state
 *
 * The hook needs a signed-in `AuthContext` and a `QueryClient` holding the profile. Passing no notice
 * seeds a profile the user may change, passing one seeds the server's read-only notice. Nothing is
 * fetched, since static rendering only reads what is seeded
 */
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import type { ReactNode } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { vi } from 'vitest'
import { userKeys } from '@/api/cache/queryKeys'
import type { ReadOnlyNotice } from '@/api/user/types'
import { AuthContext, type AuthContextValue } from '@/contexts/AuthContext'

/** The notice the server sends while the user may only read their data */
export const READ_ONLY_NOTICE: ReadOnlyNotice = {
  reason: 'This profile is being moved',
  link_label: null,
  link_url: null,
}

/**
 * Puts a node inside the providers the read-only hook needs
 *
 * @param node - What to render
 * @param notice - The read-only notice the profile holds, or null (the default) for a user who may change data
 */
export function withReadOnlyProfile(node: ReactNode, notice: ReadOnlyNotice | null = null): ReactNode {
  const client = new QueryClient()
  client.setQueryData(userKeys.profile(), { read_only: notice })
  const auth = { user: null, accessToken: 'token', loading: false, setUser: vi.fn() } as unknown as AuthContextValue
  return (
    <QueryClientProvider client={client}>
      <AuthContext.Provider value={auth}>{node}</AuthContext.Provider>
    </QueryClientProvider>
  )
}

/**
 * Renders a node to markup inside the same providers, for tests whose subject only contains a control
 * that reads the read-only reason
 */
export function renderWithProfile(node: ReactNode, notice: ReadOnlyNotice | null = null): string {
  return renderToStaticMarkup(withReadOnlyProfile(node, notice))
}
