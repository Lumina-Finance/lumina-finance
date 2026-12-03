/**
 * Covers what a control reads from an action's status once the answer is in the query cache
 *
 * These tests catch a control switched off for an action still taking a sentence another page left in the
 * cache, an open action showing a sentence, and a closed action with no sentence to show
 */
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import { useActionClosedReason, type ActionName } from '@/api/action-status'
import { actionStatusKeys } from '@/api/cache/queryKeys'

vi.mock('@/hooks/useAuth', () => ({ useAuth: () => ({ accessToken: 'token' }) }))

const SENTENCE = 'Adding is paused for your account'

function Reader({ action, enabled }: { action: ActionName; enabled?: boolean }) {
  return <p>{`reason:${useActionClosedReason(action, enabled) ?? 'none'}`}</p>
}

/** Renders a reader after the cache holds an answer for the action, as an earlier page leaves it */
function read(answer: { open: boolean; reason: string | null }, enabled?: boolean) {
  const client = new QueryClient()
  client.setQueryData(actionStatusKeys.action('add_transaction'), {
    actions: { add_transaction: { ...answer, reopens_at: null } },
  })
  return renderToStaticMarkup(
    <QueryClientProvider client={client}>
      <Reader action="add_transaction" enabled={enabled} />
    </QueryClientProvider>,
  )
}

describe('the reason a control reads for a closed action', () => {
  it('is the answer’s sentence while the action is closed', () => {
    expect(read({ open: false, reason: SENTENCE })).toContain(`reason:${SENTENCE}`)
  })

  it('is nothing while the action is open, whatever sentence the answer carries', () => {
    expect(read({ open: true, reason: SENTENCE })).toContain('reason:none')
  })

  it('is nothing for a closed answer that carries no sentence', () => {
    expect(read({ open: false, reason: null })).toContain('reason:none')
  })

  it('is nothing for a control switched off, though another page left a closed answer in the cache', () => {
    expect(read({ open: false, reason: SENTENCE }, false)).toContain('reason:none')
  })
})
