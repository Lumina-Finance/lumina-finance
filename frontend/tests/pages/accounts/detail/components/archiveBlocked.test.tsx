import { renderWithProfile } from '@tests/hooks/readOnlyFixtures'
import { describe, expect, it } from 'vitest'
import type { Account } from '@/api/accounts'
import { AccountArchiveSection } from '@/pages/accounts/detail/components/edit-identity/sections/ArchiveSection'
import { DeleteAccountPanel } from '@/pages/accounts/detail/components/edit-identity/sections/DeletePanel'
import {
  ARCHIVE_BLOCKED_BY_LATER_TRANSACTIONS_REASON,
  getArchiveReason,
} from '@/pages/accounts/detail/constants/accountDetail'

/**
 * Guards the Archive switch in Edit account. A switch that can't be used used to print its reason in red
 * under itself the moment the dialogue opened. That read as a mistake the user had made, and the switch
 * itself still looked usable. The reason now belongs to the held-off switch's tooltip
 */

// Static rendering escapes the apostrophe in the reason, so markup is matched against the escaped text
const RENDERED_REASON = ARCHIVE_BLOCKED_BY_LATER_TRANSACTIONS_REASON.replaceAll("'", '&#x27;')

const LINKED_REASON = 'This account is linked to SimpleFIN. Please unlink the account first.'

function renderArchiveSection(
  isArchiveBlocked: boolean,
  archiveLinkedReason: string | null = null,
  isLinkLoading = false,
) {
  return renderWithProfile(
    <AccountArchiveSection
      sectionNumber="02"
      isArchived={false}
      isArchiving={false}
      isLinkLoading={isLinkLoading}
      archiveReason={getArchiveReason(archiveLinkedReason, isArchiveBlocked)}
      currentBalance={0}
      currency="CAD"
      figure="balance"
      onToggle={() => {}}
    />,
  )
}

function renderDeletePanel(
  isArchiveBlocked: boolean,
  archiveLinkedReason: string | null = null,
  isLinkLoading = false,
) {
  const account = { name: 'Chequing', is_archived: false } as Account
  return renderWithProfile(
    <DeleteAccountPanel
      account={account}
      deleteStage="confirm"
      deleteNameInput=""
      deleteError={null}
      deleteLoading={false}
      isBusy={false}
      isLinkLoading={isLinkLoading}
      archiveReason={getArchiveReason(archiveLinkedReason, isArchiveBlocked)}
      onArchiveInstead={() => {}}
      onContinue={() => {}}
      onDelete={() => {}}
      onNameChange={() => {}}
    />,
  )
}

function getArchiveInsteadButton(markup: string) {
  return markup.match(/<button[^>]*>(?:(?!<\/button>).)*Archive instead(?:<\/span>)?<\/button>/s)?.[0] ?? ''
}

function getSwitch(markup: string) {
  return markup.match(/<input[^>]*role="switch"[^>]*>/)?.[0] ?? ''
}

/** The text of the hidden element that describes a control. A screen reader reads it for the control */
function getDescription(markup: string, control: string) {
  const id = control.match(/aria-describedby="([^"]+)"/)?.[1]
  if (!id) return null
  return markup.match(new RegExp(`<span id="${id}" hidden="">(.*?)</span>`))?.[1] ?? null
}

function countOf(markup: string, text: string) {
  return markup.split(text).length - 1
}

describe('the one reason archiving is unavailable', () => {
  it("is the link's when linked, the later transactions' when only they block it, and none otherwise", () => {
    expect(getArchiveReason(LINKED_REASON, false)).toBe(LINKED_REASON)
    expect(getArchiveReason(LINKED_REASON, true)).toBe(LINKED_REASON)
    expect(getArchiveReason(null, true)).toBe(ARCHIVE_BLOCKED_BY_LATER_TRANSACTIONS_REASON)
    expect(getArchiveReason(null, false)).toBeNull()
  })
})

describe('archive blocked by later-dated transactions', () => {
  it('holds the archive switch off, focusable, and describes it with the reason instead of printing it', () => {
    const markup = renderArchiveSection(true)
    const archiveSwitch = getSwitch(markup)
    expect(archiveSwitch).toContain('aria-disabled="true"')
    // A native disabled switch could not be focused, so its reason would never reach a keyboard
    expect(archiveSwitch).not.toContain('disabled=""')
    expect(getDescription(markup, archiveSwitch)).toBe(RENDERED_REASON)
    // Said once, in the hidden description and the tooltip, never as a line under the switch
    expect(countOf(markup, RENDERED_REASON)).toBe(1)
  })

  it('leaves the archive switch available without later-dated transactions', () => {
    const markup = renderArchiveSection(false)
    const archiveSwitch = getSwitch(markup)
    expect(markup).not.toContain(RENDERED_REASON)
    expect(archiveSwitch).not.toContain('aria-disabled')
    expect(archiveSwitch).not.toContain('disabled=""')
    expect(archiveSwitch).not.toContain('aria-describedby')
  })

  // It stays focusable and hoverable so the reason can be shown, which a native disabled button can't be
  it('holds off the archive shortcut in the delete confirmation with its own reason', () => {
    const markup = renderDeletePanel(true)
    const blocked = getArchiveInsteadButton(markup)
    expect(blocked).toContain('aria-disabled="true"')
    expect(blocked).not.toContain('disabled=""')
    expect(getDescription(markup, blocked)).toBe(RENDERED_REASON)

    const available = getArchiveInsteadButton(renderDeletePanel(false))
    expect(available).not.toContain('aria-disabled="true"')
    expect(available).not.toContain('disabled=""')
  })
})

describe('archive held back by a link', () => {
  it('holds the switch off and describes it with the link reason, without printing it', () => {
    const markup = renderArchiveSection(false, LINKED_REASON)
    const archiveSwitch = getSwitch(markup)
    expect(archiveSwitch).toContain('aria-disabled="true"')
    expect(archiveSwitch).not.toContain('disabled=""')
    expect(getDescription(markup, archiveSwitch)).toBe(LINKED_REASON)
    expect(countOf(markup, LINKED_REASON)).toBe(1)
  })

  it('describes the archive shortcut with the same reason without disabling it', () => {
    const markup = renderDeletePanel(false, LINKED_REASON)
    const button = getArchiveInsteadButton(markup)
    expect(button).toContain('aria-disabled="true"')
    expect(button).not.toContain('disabled=""')
    expect(getDescription(markup, button)).toBe(LINKED_REASON)
  })
})

describe('archive held back while the link is read', () => {
  // How the held row looks, faded or not, is checked in the browser, where the styles apply
  it('disables the switch and the archive shortcut alike, without giving either a reason', () => {
    const section = renderArchiveSection(false, null, true)
    expect(section).toMatch(/<input[^>]*role="switch"[^>]*disabled=""/)
    expect(section).not.toContain('aria-describedby')

    const button = getArchiveInsteadButton(renderDeletePanel(false, null, true)).match(/^<button[^>]*>/)?.[0] ?? ''
    expect(button).toContain('disabled=""')
    expect(button).not.toContain('aria-describedby')
  })
})
