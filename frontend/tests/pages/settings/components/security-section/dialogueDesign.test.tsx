/**
 * Guards the design of the "Passkey added" dialogue in Settings, Security: it once had only a bold heading and
 * a full-width button, while the step-up check and the recovery codes dialogue have a labelled rail, an eyebrow
 * above the serif title and a footer, so one flow read as two kinds of dialogue. Looks such as the title's font
 * are checked on screen, in the browser captures
 */
import type { ReactNode } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import { PasskeyAddedModal } from '@/pages/settings/components/security-section/PasskeyAddedModal'

// The modal shell opens in a portal that needs a browser, so a dialogue's content is drawn without it
vi.mock('@/components/modal/Shell', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/components/modal/Shell')>()),
  ModalShell: ({ children }: { children: ReactNode }) => <div>{children}</div>,
}))

describe('Passkey added dialogue', () => {
  it('draws a rail, an eyebrow above the title and the one button that closes it', () => {
    const markup = renderToStaticMarkup(<PasskeyAddedModal open onClose={() => {}} />)
    expect(markup.match(/<h3 id="passkey-added-title"[^>]*>(.*?)<\/h3>/)?.[1]).toBe('Passkey added')
    // The rail's label and the eyebrow above the title each hold the word
    expect(markup.split('>Passkey<').length - 1).toBe(2)
    const buttons = Array.from(
      markup.matchAll(/<button([^>]*)>(.*?)<\/button>/g),
      ([, attributes, content]) =>
        content.replace(/<[^>]*>/g, '') || (attributes.match(/aria-label="([^"]*)"/)?.[1] ?? ''),
    )
    expect(buttons).toEqual(['Close', 'Done'])
    // Done sits in the footer the sibling dialogues pin to the bottom, never loose in the body
    expect(markup).toMatch(/class="app-modal-footer"[^>]*>.*Done.*<\/div>/)
  })
})
