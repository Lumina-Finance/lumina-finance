/**
 * Tests the overlay of a failed import: the server's reason, which stays English, is marked as English
 * while the note after it keeps the page's language
 */
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { ImportProgressOverlay } from '@/pages/imports/components'

function render(errorReason?: string) {
  return renderToStaticMarkup(
    <ImportProgressOverlay
      error="Nothing was added to your ledger."
      errorReason={errorReason}
      onScreen
      returnFocusTo={null}
      returnFocusFallbackRef={{ current: null }}
      onDone={() => {}}
      onReturnToImport={() => {}}
      phase="error"
      steps={undefined}
      summary=""
    />,
  )
}

describe('the overlay of a failed import', () => {
  it("marks the server's reason as English and leaves the note about what was saved unmarked", () => {
    const markup = render('Account is archived')

    // The screen reader's status line holds the reason too, so the marked reason shows twice
    expect(markup.match(/<span lang="en"[^>]*>Account is archived<\/span>/g)).toHaveLength(2)
    expect(markup).toMatch(/Account is archived<\/span>\s*Nothing was added to your ledger\./)
    expect(markup).not.toContain('Nothing was added to your ledger.</span>')
  })

  it('marks nothing as English when the failure has no server reason', () => {
    expect(render()).not.toContain('lang=')
  })
})

describe('the overlay of a finished import', () => {
  function renderFinished(warning?: string) {
    return renderToStaticMarkup(
      <ImportProgressOverlay
        error={null}
        onScreen
        returnFocusTo={null}
        returnFocusFallbackRef={{ current: null }}
        onDone={() => {}}
        onReturnToImport={() => {}}
        phase="success"
        steps={undefined}
        summary="2 transactions imported"
        warning={warning}
      />,
    )
  }

  it('says what was cut in the warning colour, apart from the summary in the success colour', () => {
    const markup = renderFinished('1 note cut to 500 characters')

    expect(markup).toMatch(/color:var\(--app-warning-text\)[^>]*>1 note cut to 500 characters<\/p>/)
    expect(markup).toMatch(/color:var\(--app-positive\)[^>]*><span[^>]*>2 transactions imported/)
    expect(markup).not.toMatch(/color:var\(--app-positive\)[^>]*>1 note cut/)
  })

  it('reads the cut notes to a screen reader after the summary', () => {
    expect(renderFinished('1 note cut to 500 characters')).toMatch(
      /role="status"[^>]*>[^<]*2 transactions imported 1 note cut to 500 characters\./,
    )
  })

  it('draws no warning where nothing was cut', () => {
    const markup = renderFinished()

    expect(markup).not.toContain('--app-warning-text')
    expect(markup).not.toContain('cut to')
  })
})
