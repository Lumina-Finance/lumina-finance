/**
 * Covers which sign-in provider buttons a build draws in place of the app's own on the sign-in page
 *
 * These tests catch a build with no buttons changing the page, a provider the build doesn't claim losing the
 * app's own button, a claimed provider drawn in the wrong place or order, with the wrong provider details,
 * theme, waiting or disabled state, a click that starts anything but that provider's sign-in, and a second
 * sign-in starting while one is under way
 */
import { renderToStaticMarkup } from 'react-dom/server'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { OidcProviderButtons } from '@/pages/auth/components/OidcProviderButtons'
import type { SignInProviderButtonProps, SignInProviderButtonSlot } from '@/slots/signInProviderButton'
import { buildButtonSlugs, drawing, offeredProvider } from '@tests/components/signInProviderFixtures'

const state = vi.hoisted(() => ({
  slot: null as SignInProviderButtonSlot | null,
  isDark: false,
  startedAddresses: [] as string[],
}))

vi.mock('@/slots/signInProviderButton', () => ({
  get SignInProviderButtons() {
    return state.slot
  },
}))
vi.mock('@/hooks/useAppDarkMode', () => ({ useAppDarkMode: () => state.isDark }))
vi.mock('@/api/server', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/api/server')>()),
  fetchFromServer: (path: string) => {
    state.startedAddresses.push(path)
    return new Promise(() => {})
  },
}))

const PROVIDERS = [
  offeredProvider('google', 'Google'),
  offeredProvider('apple', 'Apple'),
  offeredProvider('company', 'Company'),
]

let drawn: SignInProviderButtonProps[] = []

function render(autoStartSlug?: string) {
  // The app's own button's label crossfade asks the window whether motion is reduced
  vi.stubGlobal('window', { matchMedia: () => ({ matches: true }) })
  return renderToStaticMarkup(<OidcProviderButtons providers={PROVIDERS} autoStartSlug={autoStartSlug} />)
}

const byProvider = () => Object.fromEntries(drawn.map((props) => [props.provider.slug, props]))

beforeEach(() => {
  vi.unstubAllGlobals()
  state.slot = null
  state.isDark = false
  state.startedAddresses = []
  drawn = []
})

describe('the sign-in page with no provider buttons from a build', () => {
  it('draws the app’s own button for every provider, whether the build has no buttons or claims no provider', () => {
    const own = ['title="Continue with Google"', 'title="Continue with Apple"', 'title="Continue with Company"']

    const unfilled = render()
    state.slot = drawing(drawn)
    const claimsNone = render()

    for (const markup of [unfilled, claimsNone]) {
      expect(buildButtonSlugs(markup)).toEqual([])
      for (const title of own) expect(markup).toContain(title)
    }
    expect(drawn).toHaveLength(0)
  })
})

describe('the sign-in page with a build drawing some providers', () => {
  it('draws the build’s button for each provider it claims, in the list’s order, and the app’s own for the rest', () => {
    state.slot = drawing(drawn, 'google', 'apple')

    const markup = render()

    expect(buildButtonSlugs(markup)).toEqual(['google', 'apple'])
    expect(markup).not.toContain('title="Continue with Google"')
    expect(markup).not.toContain('title="Continue with Apple"')
    expect(markup).toContain('title="Continue with Company"')
    expect(markup.indexOf('data-build-button="apple"')).toBeLessThan(markup.indexOf('title="Continue with Company"'))
  })

  it('draws a claimed provider after an unclaimed one that comes first in the list', () => {
    state.slot = drawing(drawn, 'company')

    const markup = render()

    expect(markup.indexOf('title="Continue with Google"')).toBeLessThan(markup.indexOf('data-build-button="company"'))
  })

  it('passes the provider’s slug, display name and logo address, and no other logo', () => {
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

  it('leaves every drawn button enabled and not waiting before anything is chosen', () => {
    state.slot = drawing(drawn, 'google', 'apple')

    render()

    expect(drawn).toHaveLength(2)
    expect(drawn.every((props) => !props.isPending && !props.isDisabled)).toBe(true)
  })

  it('shows the chosen provider as waiting and disables every drawn button, its own included', () => {
    state.slot = drawing(drawn, 'google', 'apple')

    // A native app's own button opened the page, so that provider's sign-in is under way from the start
    render('google')

    expect(byProvider().google).toMatchObject({ isPending: true, isDisabled: true })
    expect(byProvider().apple).toMatchObject({ isPending: false, isDisabled: true })
  })

  it('hands the button the app’s own click, and that click asks the API to start that provider’s sign-in', () => {
    state.slot = drawing(drawn, 'apple')
    render()

    byProvider().apple.onClick()

    expect(state.startedAddresses).toEqual(['/auth/oidc/apple/authorize'])
  })

  it('starts nothing when a button is clicked while another provider’s sign-in is under way', () => {
    state.slot = drawing(drawn, 'google', 'apple')
    render('google')

    byProvider().apple.onClick()

    expect(state.startedAddresses).toEqual([])
  })
})
