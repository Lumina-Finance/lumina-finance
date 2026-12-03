/**
 * Tests Commit import while a check the server runs before it holds it: the button stays reachable
 * but off, the reason is printed and described to a screen reader the way a build error is, a failed
 * check offers a retry, and the answers' own problem is said first
 */
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import type { ReactNode } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import type { ActionName } from '@/api/action-status'
import { actionStatusKeys, userKeys } from '@/api/cache/queryKeys'
import type { ReadOnlyNotice } from '@/api/user/types'
import { ImportCommitFooter, type ImportCommitCheck } from '@/pages/imports/components'
import { READ_ONLY_NOTICE, withReadOnlyProfile } from '@tests/hooks/readOnlyFixtures'
import { OFX_HELD_CHECK_FAILED_MESSAGE, OFX_HELD_CHECK_RUNNING_MESSAGE } from '@/pages/imports/ofx/constants'
import { FlowWordingContext, MIGRATE_WORDING } from '@/pages/imports/utils/flowWording'

// The status read only needs the sign-in's token to send a request, and none is sent while rendering
vi.mock('@/hooks/useAuth', () => ({ useAuth: () => ({ accessToken: 'token' }) }))

const RUNNING: ImportCommitCheck = { state: 'running', message: OFX_HELD_CHECK_RUNNING_MESSAGE, onRetry: () => {} }
const FAILED: ImportCommitCheck = { state: 'failed', message: OFX_HELD_CHECK_FAILED_MESSAGE, onRetry: () => {} }
const PAUSED_BY_A_LIMIT = 'Importing is paused for this account'

/**
 * Renders the page's markup, with the server's closed answers and the profile's read-only notice the way
 * an earlier question left them in the cache
 */
function renderPage(
  node: ReactNode,
  closed: Partial<Record<ActionName, string>> = {},
  notice: ReadOnlyNotice | null = null,
) {
  const client = new QueryClient()
  client.setQueryData(userKeys.profile(), { read_only: notice })
  for (const [action, reason] of Object.entries(closed)) {
    client.setQueryData(actionStatusKeys.action(action as ActionName), {
      actions: { [action]: { open: false, reason, reopens_at: null } },
    })
  }
  return renderToStaticMarkup(<QueryClientProvider client={client}>{node}</QueryClientProvider>)
}

function render(
  props: { check?: ImportCommitCheck | null; buildError?: string | null; canCommit?: boolean },
  notice: ReadOnlyNotice | null = null,
) {
  return renderToStaticMarkup(
    withReadOnlyProfile(
      <ImportCommitFooter
        importError={null}
        canCommit={props.canCommit ?? false}
        imported={false}
        onCommit={() => {}}
        className=""
        {...props}
      />,
      notice,
    ),
  )
}

/** The button's markup, and the markup of the line that has the id the button is described by */
function readButton(markup: string) {
  const button =
    markup.match(/<button[^>]*>(?:(?!<\/button>)[\s\S])*Commit import(?:(?!<\/button>)[\s\S])*<\/button>/)?.[0] ?? ''
  const describedBy = button.match(/aria-describedby="([^"]+)"/)?.[1]
  const line = describedBy ? markup.match(new RegExp(`<p[^>]*id="${describedBy}"[^>]*>([^<]*)</p>`)) : null
  return { button, describedBy, lineText: line?.[1] }
}

describe('Commit import while the held-rows check runs', () => {
  it('is off but focusable, and a screen reader hears the line saying what it waits for', () => {
    const { button, describedBy, lineText } = readButton(render({ check: RUNNING }))

    expect(button).toContain('aria-disabled="true"')
    expect(button).not.toContain(' disabled')
    expect(describedBy).toBeDefined()
    expect(lineText).toBe(OFX_HELD_CHECK_RUNNING_MESSAGE)
  })

  it('is described by the failure when the check could not be answered, and offers another go', () => {
    const markup = render({ check: FAILED })
    const { button, lineText } = readButton(markup)

    expect(button).toContain('aria-disabled="true"')
    // The markup writes the apostrophe as an entity
    expect(lineText).toBe(OFX_HELD_CHECK_FAILED_MESSAGE.replace("'", '&#x27;'))
    expect(markup).toContain('role="alert"')
    expect(markup).toContain('Try again')
  })

  it('says what the answers still need first, and the check once they need nothing', () => {
    const withError = readButton(render({ check: RUNNING, buildError: 'Choose an account for the statement.' }))

    expect(withError.lineText).toBe('Choose an account for the statement.')
    expect(render({ check: RUNNING, buildError: 'Choose an account for the statement.' })).not.toContain(
      OFX_HELD_CHECK_RUNNING_MESSAGE,
    )
  })

  it('shows neither line and is a plain button once the check has answered', () => {
    const markup = render({ check: null, canCommit: true })

    expect(markup).not.toContain('aria-disabled')
    expect(markup).not.toContain(OFX_HELD_CHECK_RUNNING_MESSAGE)
    expect(markup).not.toContain('Try again')
  })
})

describe('Commit import while the user may only read their data', () => {
  it('is held off with the read-only reason, though the answers are ready, and stays focusable', () => {
    const { button } = readButton(render({ check: null, canCommit: true }, READ_ONLY_NOTICE))

    expect(button).toContain('aria-disabled="true"')
    expect(button).not.toMatch(/ disabled=""/)
    expect(render({ check: null, canCommit: true }, READ_ONLY_NOTICE)).toContain('Your data is read-only')
  })

  it("gives the read-only reason before a limit's sentence, since it holds back every action", () => {
    const ready = { importError: null, canCommit: true, imported: false, onCommit: () => {}, className: '' }
    const markup = renderPage(
      <ImportCommitFooter {...ready} />,
      { import_bank_file: PAUSED_BY_A_LIMIT },
      READ_ONLY_NOTICE,
    )

    expect(markup).toContain('Your data is read-only')
    expect(markup).not.toContain(PAUSED_BY_A_LIMIT)
  })
})

describe('Commit import after the server refused the import', () => {
  it("marks the server's English reason with its language only when it is told to", () => {
    const props = {
      importError: 'Account is archived',
      canCommit: true,
      imported: false,
      onCommit: () => {},
      className: '',
    }

    expect(renderToStaticMarkup(withReadOnlyProfile(<ImportCommitFooter {...props} importErrorLang="en" />))).toContain(
      '<span lang="en">Account is archived</span>',
    )
    expect(renderToStaticMarkup(withReadOnlyProfile(<ImportCommitFooter {...props} />))).not.toContain('lang=')
  })
})

describe('Commit import label', () => {
  const props = { importError: null, canCommit: false, onCommit: () => {}, className: '' }

  it('hides the label it does not show from a screen reader, so the button is named by the one it shows', () => {
    const commit = renderToStaticMarkup(withReadOnlyProfile(<ImportCommitFooter {...props} imported={false} />))
    const finished = renderToStaticMarkup(withReadOnlyProfile(<ImportCommitFooter {...props} imported />))

    expect(commit).toMatch(/aria-hidden="true"[^>]*>Imported</)
    expect(commit).toMatch(/aria-hidden="false"[^>]*>Commit import</)
    expect(finished).toMatch(/aria-hidden="true"[^>]*>Commit import</)
    expect(finished).toMatch(/aria-hidden="false"[^>]*>Imported</)
  })
})

describe('Commit import while a limit has paused importing', () => {
  const ready = { importError: null, canCommit: true, imported: false, onCommit: () => {}, className: '' }

  it("is off but focusable with the server's sentence, even when the answers are all complete", () => {
    const markup = renderPage(<ImportCommitFooter {...ready} />, { import_bank_file: PAUSED_BY_A_LIMIT })
    const { button } = readButton(markup)

    expect(button).toContain('aria-disabled="true"')
    expect(button).not.toContain(' disabled')
    expect(markup).toContain(PAUSED_BY_A_LIMIT)
  })

  it('stays a plain button while nothing has paused it', () => {
    expect(readButton(renderPage(<ImportCommitFooter {...ready} />)).button).not.toContain('aria-disabled')
  })

  it('asks about the migration kind on the migrate page, and a pause on the other kind never holds it', () => {
    const migrate = (closed: Partial<Record<ActionName, string>>) =>
      renderPage(
        <FlowWordingContext.Provider value={MIGRATE_WORDING}>
          <ImportCommitFooter {...ready} />
        </FlowWordingContext.Provider>,
        closed,
      )

    expect(migrate({ import_migration: PAUSED_BY_A_LIMIT })).toContain(PAUSED_BY_A_LIMIT)
    expect(migrate({ import_bank_file: PAUSED_BY_A_LIMIT })).not.toContain(PAUSED_BY_A_LIMIT)
  })

  it("gives the pause as the button's reason while the answers' own problem stays printed above it", () => {
    const markup = renderPage(<ImportCommitFooter {...ready} canCommit={false} buildError="Choose an account." />, {
      import_bank_file: PAUSED_BY_A_LIMIT,
    })
    const { button, lineText } = readButton(markup)

    expect(markup).toContain('Choose an account.')
    expect(markup).toContain(PAUSED_BY_A_LIMIT)
    expect(button).toContain('aria-disabled="true"')
    // The printed line no longer describes the button, since the pause is what holds it off
    expect(lineText).toBeUndefined()
  })
})
