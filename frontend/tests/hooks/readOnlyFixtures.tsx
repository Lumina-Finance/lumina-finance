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
import { expect, vi } from 'vitest'
import { userKeys } from '@/api/cache/queryKeys'
import type { ReadOnlyNotice } from '@/api/user/types'
import { AuthContext, type AuthContextValue } from '@/contexts/AuthContext'

/** The notice the server sends while the user may only read their data */
export const READ_ONLY_NOTICE: ReadOnlyNotice = {
  title: 'Changes are paused',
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

/** The opening tag of the button whose accessible name (its `aria-label`, else its text) is `name`, or '' */
export function buttonTagNamed(markup: string, name: string): string {
  return buttonTagsNamed(markup, name)[0] ?? ''
}

/** The opening tags of every button whose accessible name is `name`, such as a control drawn once for each width */
export function buttonTagsNamed(markup: string, name: string): string[] {
  const tags: string[] = []
  for (const part of markup.split('<button').slice(1)) {
    const tag = `<button${part.slice(0, part.indexOf('>') + 1)}`
    const text = part.slice(part.indexOf('>') + 1, part.indexOf('</button>')).replace(/<[^>]+>/g, '')
    const label = tag.match(/aria-label="([^"]*)"/)?.[1]
    if ((label ?? text.trim()) === name && !tag.includes('aria-hidden="true"')) tags.push(tag)
  }
  return tags
}

/**
 * Asserts that the named button is held back by the read-only reason: marked `aria-disabled`, focusable
 * (not `disabled`), and described by the reason
 *
 * @param markup - A render with the read-only notice
 * @param name - The button's accessible name
 */
export function expectHeldBack(markup: string, name: string): void {
  const tag = buttonTagNamed(markup, name)
  expect(tag, `${name} is drawn`).not.toBe('')
  expect(tag, `${name} is held back`).toContain('aria-disabled="true"')
  expect(tag, `${name} stays focusable`).not.toMatch(/\sdisabled=""/)
  const describedBy = tag.match(/aria-describedby="([^"]*)"/)?.[1].split(' ') ?? []
  const descriptions = describedBy.map((id) => markup.split(` id="${id}"`)[1]?.split('</')[0] ?? '')
  expect(descriptions.join(' '), `${name} is described by the reason`).toContain('Your data is read-only')
}

/** Asserts that the named button is drawn and not held back */
export function expectOpen(markup: string, name: string): void {
  const tag = buttonTagNamed(markup, name)
  expect(tag, `${name} is drawn`).not.toBe('')
  expect(tag, `${name} is open`).not.toContain('aria-disabled="true"')
}
