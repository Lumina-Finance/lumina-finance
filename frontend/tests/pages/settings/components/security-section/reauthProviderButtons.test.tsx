/**
 * Covers which provider buttons a build draws in place of the app's own in the dialogue asking an account to
 * confirm it's them
 *
 * These tests catch a build with no buttons changing the dialogue, a linked provider the build doesn't claim
 * losing the app's own button, a claimed provider drawn in the wrong place or order, with the wrong provider
 * details, theme, waiting or disabled state, and a click that chooses anything but that provider or chooses
 * one while another is under way
 */
import { renderToStaticMarkup } from 'react-dom/server'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { ReauthProviderButtons } from '@/pages/settings/components/security-section/ReauthProviderButtons'
import type { SignInProviderButtonProps, SignInProviderButtonSlot } from '@/slots/signInProviderButton'
import { buildButtonSlugs, drawing, linkedIdentity } from '@tests/components/signInProviderFixtures'

const state = vi.hoisted(() => ({ slot: null as SignInProviderButtonSlot | null, isDark: false }))

vi.mock('@/slots/signInProviderButton', () => ({
  get SignInProviderButtons() {
    return state.slot
  },
}))
vi.mock('@/hooks/useAppDarkMode', () => ({ useAppDarkMode: () => state.isDark }))

const IDENTITIES = [
  linkedIdentity('google', 'Google'),
  linkedIdentity('apple', 'Apple'),
  linkedIdentity('company', 'Company'),
]

let drawn: SignInProviderButtonProps[] = []
let chosen: string[] = []

function render(busySlug: string | null = null) {
  // The app's own button's label crossfade asks the window whether motion is reduced
  vi.stubGlobal('window', { matchMedia: () => ({ matches: true }) })
  return renderToStaticMarkup(
    <ReauthProviderButtons providers={IDENTITIES} busySlug={busySlug} onChoose={(slug) => chosen.push(slug)} />,
  )
}

const byProvider = () => Object.fromEntries(drawn.map((props) => [props.provider.slug, props]))

beforeEach(() => {
  vi.unstubAllGlobals()
  state.slot = null
  state.isDark = false
  drawn = []
  chosen = []
})

describe('the confirmation dialogue with no provider buttons from a build', () => {
  it('lists each linked provider by its name on the app’s own button, whether the build has no buttons or claims none', () => {
    const unfilled = render()
    state.slot = drawing(drawn)
    const claimsNone = render()

    for (const markup of [unfilled, claimsNone]) {
      expect(buildButtonSlugs(markup)).toEqual([])
      for (const name of ['Google', 'Apple', 'Company']) expect(markup).toContain(`title="${name}"`)
    }
    expect(drawn).toHaveLength(0)
  })

  it('shows each linked provider’s own logo on the app’s own button', () => {
    state.slot = drawing(drawn, 'google')

    const markup = render()

    // Google is drawn by the build, so only the two the app draws show a logo here
    expect(markup).not.toContain('/logos/google')
    expect(markup).toContain('/logos/apple')
    expect(markup).toContain('/logos/company')
  })
})

describe('the confirmation dialogue with a build drawing some providers', () => {
  it('draws the build’s button for each linked provider it claims, in the list’s order, and the app’s own for the rest', () => {
    state.slot = drawing(drawn, 'google', 'apple')

    const markup = render()

    expect(buildButtonSlugs(markup)).toEqual(['google', 'apple'])
    expect(markup).not.toContain('title="Google"')
    expect(markup).not.toContain('title="Apple"')
    expect(markup).toContain('title="Company"')
    expect(markup.indexOf('data-build-button="apple"')).toBeLessThan(markup.indexOf('title="Company"'))
  })

  it('passes the linked provider’s slug, display name and logo address, and no other logo', () => {
    state.slot = drawing(drawn, 'google')

    render()

    expect(drawn.map((props) => props.provider)).toEqual([
      { slug: 'google', display_name: 'Google', logo_url: '/logos/google' },
    ])
  })

  it('passes the theme the page is showing', () => {
    state.slot = drawing(drawn, 'google')

    render()
    state.isDark = true
    render()

    expect(drawn.map((props) => props.theme)).toEqual(['light', 'dark'])
  })

  it('leaves every drawn button enabled and not waiting before a provider is chosen', () => {
    state.slot = drawing(drawn, 'google', 'apple')

    render()

    expect(drawn).toHaveLength(2)
    expect(drawn.every((props) => !props.isPending && !props.isDisabled)).toBe(true)
  })

  it('shows the chosen provider as waiting and disables every drawn button, its own included', () => {
    state.slot = drawing(drawn, 'google', 'apple')

    render('apple')

    expect(byProvider().apple).toMatchObject({ isPending: true, isDisabled: true })
    expect(byProvider().google).toMatchObject({ isPending: false, isDisabled: true })
  })

  it('hands the button a click that chooses that provider', () => {
    state.slot = drawing(drawn, 'google', 'apple')
    render()

    byProvider().apple.onClick()

    expect(chosen).toEqual(['apple'])
  })

  it('chooses nothing when a button is clicked while another provider is being confirmed', () => {
    state.slot = drawing(drawn, 'google', 'apple')
    render('google')

    byProvider().apple.onClick()

    expect(chosen).toEqual([])
  })
})
