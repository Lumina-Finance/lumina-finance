/**
 * Covers the reason every data-changing control reads while the user may only read their data
 *
 * These tests catch the reason missing while the server's read-only notice is held, and a reason
 * showing for a user who may change their data
 */
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { READ_ONLY_REASON, useReadOnlyReason } from '@/hooks/useReadOnlyReason'
import { READ_ONLY_NOTICE, withReadOnlyProfile } from './readOnlyFixtures'

function Reason() {
  return <p>{useReadOnlyReason() ?? 'none'}</p>
}

describe('useReadOnlyReason', () => {
  it('gives the read-only sentence while the profile holds a notice', () => {
    expect(renderToStaticMarkup(withReadOnlyProfile(<Reason />, READ_ONLY_NOTICE))).toBe(
      '<p>Your data is read-only</p>',
    )
    expect(READ_ONLY_REASON).toBe('Your data is read-only')
  })

  it('gives null when the profile holds no notice', () => {
    expect(renderToStaticMarkup(withReadOnlyProfile(<Reason />))).toBe('<p>none</p>')
  })
})
