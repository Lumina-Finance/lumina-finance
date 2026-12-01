/**
 * Guards what a read-only user reads at the top of every page: the server's reason in its own words,
 * its link only when the server gives one, opening in a new tab, and nothing while the user may
 * change their data
 */
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { READ_ONLY_TITLE, ReadOnlyNoticeView } from '@/components/feedback/ReadOnlyNotice'

const REASON = 'Your data stays readable while this is sorted out'

describe('the read-only notice', () => {
  it('gives the title and the server reason, with the server link opening in a new tab', () => {
    const markup = renderToStaticMarkup(
      <ReadOnlyNoticeView
        notice={{ reason: REASON, link_label: 'See what to do', link_url: 'https://example.com/help' }}
      />,
    )

    expect(markup).toContain(READ_ONLY_TITLE)
    expect(markup).toContain(REASON)
    expect(markup).toMatch(
      /<a href="https:\/\/example.com\/help" target="_blank" rel="noreferrer"[^>]*>See what to do<\/a>/,
    )
  })

  it('draws no link when the server gives none', () => {
    const markup = renderToStaticMarkup(
      <ReadOnlyNoticeView notice={{ reason: REASON, link_label: null, link_url: null }} />,
    )

    expect(markup).toContain(REASON)
    expect(markup).not.toContain('<a ')
  })

  it('shows nothing, in a region a screen reader is already watching, while the user may change their data', () => {
    const markup = renderToStaticMarkup(<ReadOnlyNoticeView notice={null} />)

    expect(markup).toMatch(/^<div role="status"[^>]*><\/div>$/)
  })
})
