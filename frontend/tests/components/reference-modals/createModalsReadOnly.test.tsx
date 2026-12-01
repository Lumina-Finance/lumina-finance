/**
 * Covers the dialogues that create a category, create a tax-advantaged category, and add or correct an
 * institution, while the user may only read their data
 *
 * These tests catch a submit button that stays live once the server says the data is read-only, and one
 * held back for a user who may change their data. Each dialogue is its own component with its own footer,
 * so each has its own case
 */
import type { ReactNode } from 'react'
import { describe, expect, it, vi } from 'vitest'

// The crossfade needs a browser to mount, so a button's content is drawn without its animated layers
vi.mock('@/components/loading/Crossfade', () => ({ Crossfade: ({ children }: { children: unknown }) => children }))
vi.mock('@/components/modal/Shell', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/components/modal/Shell')>()),
  ModalShell: ({ open, children }: { open: boolean; children: ReactNode }) => (open ? <div>{children}</div> : null),
}))

import CreateCategoryModal from '@/components/reference-modals/CreateCategoryModal'
import CreateMerchantModal from '@/components/reference-modals/CreateMerchantModal'
import CreateTagModal from '@/components/reference-modals/CreateTagModal'
import InstitutionModal from '@/components/reference-modals/InstitutionModal'
import CreateTaxAdvantagedCategoryModal from '@/pages/settings/components/tax-advantaged/tax-advantaged-categories-section/modals/CreateCategoryModal'
import { expectHeldBack, expectOpen, READ_ONLY_NOTICE, renderWithProfile } from '@tests/hooks/readOnlyFixtures'

const dialogues: [string, (notice: typeof READ_ONLY_NOTICE | null) => string, string][] = [
  [
    'category',
    (notice) => renderWithProfile(<CreateCategoryModal open onClose={() => {}} onCreated={() => {}} />, notice),
    'Create category',
  ],
  [
    'tax-advantaged category',
    (notice) =>
      renderWithProfile(
        <CreateTaxAdvantagedCategoryModal open currencies={[]} onClose={() => {}} userBaseCurrency="CAD" />,
        notice,
      ),
    'Create category',
  ],
  [
    'merchant',
    (notice) =>
      renderWithProfile(
        <CreateMerchantModal open categoryOptions={[]} onClose={() => {}} onCreated={() => {}} />,
        notice,
      ),
    'Create merchant',
  ],
  [
    'tag',
    (notice) => renderWithProfile(<CreateTagModal open onClose={() => {}} onCreated={() => {}} />, notice),
    'Create',
  ],
  [
    'institution',
    (notice) =>
      renderWithProfile(<InstitutionModal open initialName="" onClose={() => {}} onSaved={() => {}} />, notice),
    'Create',
  ],
]

describe('the create dialogues', () => {
  it.each(dialogues)(
    'holds the %s submit back with the reason while the user may only read',
    (_kind, render, label) => {
      expectHeldBack(render(READ_ONLY_NOTICE), label)
    },
  )

  it.each(dialogues)('leaves the %s submit open for a user who may change data', (_kind, render, label) => {
    const markup = render(null)

    expectOpen(markup, label)
    expect(markup).not.toContain('Your data is read-only')
  })
})
