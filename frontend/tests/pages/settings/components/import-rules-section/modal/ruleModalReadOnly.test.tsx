/**
 * Covers the import rule editor while the user may only read their data
 *
 * These tests catch the editor opening with live fields or a live Create rule or Save once the server says
 * the data is read-only, and the editor held back for a user who may change their data. Opening the editor
 * stays possible, so a row's click still shows the rule
 */
import type { ReactNode } from 'react'
import { describe, expect, it, vi } from 'vitest'

// The crossfade needs a browser to mount, so a button's content is drawn without its animated layers
vi.mock('@/components/loading/Crossfade', () => ({ Crossfade: ({ children }: { children: unknown }) => children }))
vi.mock('@/components/modal/Shell', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/components/modal/Shell')>()),
  ModalShell: ({ open, children }: { open: boolean; children: ReactNode }) => (open ? <div>{children}</div> : null),
}))
vi.mock('@/hooks/useAuth', () => ({
  useAuth: () => ({ user: { id: 'user-1', tz: 'America/Toronto', base_currency: 'CAD' }, accessToken: 'token' }),
}))

import RuleModal from '@/pages/settings/components/import-rules-section/modal/Modal'
import { buttonTagNamed, expectHeldBack, READ_ONLY_NOTICE, renderWithProfile } from '@tests/hooks/readOnlyFixtures'

function render(notice: typeof READ_ONLY_NOTICE | null) {
  return renderWithProfile(<RuleModal open rule={null} onClose={() => {}} onExitComplete={() => {}} />, notice)
}

describe('the import rule editor', () => {
  it('disables its fields and holds Create rule back with the reason while the user may only read', () => {
    const markup = render(READ_ONLY_NOTICE)

    expect(/<fieldset\b[^>]*>/.exec(markup)?.[0]).toContain('disabled=""')
    expectHeldBack(markup, 'Create rule')
  })

  it('leaves the fields and Create rule open for a user who may change data', () => {
    const markup = render(null)

    expect(/<fieldset\b[^>]*>/.exec(markup)?.[0]).not.toContain('disabled=""')
    expect(buttonTagNamed(markup, 'Create rule')).not.toContain('Your data')
    expect(markup).not.toContain('Your data is read-only')
  })
})
