/**
 * Covers the view that follows a request to create an account, shared by the password and provider sign-ups
 *
 * These tests catch a view that drops the address the link was sent to, loses the line for a repeated
 * request, or shows that line to someone who has not asked before
 */
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { CheckYourEmail } from '@/pages/auth/components/CheckYourEmail'

/** The markup of the view for the given address and request count */
function render(repeated?: boolean) {
  return renderToStaticMarkup(<CheckYourEmail email="ada@example.com" repeated={repeated} onBack={() => {}} />)
}

describe('the check your email view', () => {
  it('names the address and says the account is finished from the link', () => {
    const markup = render()

    expect(markup).toContain('Check your email to finish creating your account')
    expect(markup).toContain('ada@example.com')
    expect(markup).toContain('Open its link to finish creating your account before you log in.')
    expect(markup).toContain('Back to login')
  })

  it('says nothing about a repeated request the first time', () => {
    expect(render()).not.toContain('Already asked for a link today?')
  })

  it('points a repeated request to the newest link', () => {
    expect(render(true)).toContain('Already asked for a link today? Use the newest one in your inbox or spam folder.')
  })
})
