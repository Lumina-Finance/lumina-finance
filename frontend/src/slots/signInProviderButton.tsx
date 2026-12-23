import type { ComponentType } from 'react'

export type SignInProviderButtonProps = {
  /** The provider as the app's provider list gives it */
  provider: {
    slug: string
    display_name: string
    /** Relative to the API root, null for a provider without a logo */
    logo_url: string | null
  }

  /** The theme the page is showing. A switch of theme while the page is open changes it */
  theme: 'light' | 'dark'

  /** The app's own handler. It starts this provider's sign-in, and the button calls it and does nothing else on click */
  onClick: () => void

  /** Whether this provider's sign-in is under way. It stays true while the browser is sent to the provider */
  isPending: boolean

  /** Whether any provider's sign-in is under way, this one's included, so a second one never starts */
  isDisabled: boolean
}

export type SignInProviderButtonSlot = {
  /** Whether the build draws this provider's button, by the provider's slug. Any other provider gets the app's own */
  draws: (slug: string) => boolean

  /** The button drawn for each provider `draws` claims. It is a real button, named by its visible label */
  Button: ComponentType<SignInProviderButtonProps>
}

/**
 * The sign-in provider buttons code built on the app can draw in place of the app's own, on the sign-in and
 * sign-up page and in the dialogue that asks an account to confirm it's them
 *
 * Left null, as here, every provider's button is the app's own. A build fills it by replacing this file
 * before `vite build` with one exporting `SignInProviderButtons` as `{ draws, Button }`
 */
export const SignInProviderButtons: SignInProviderButtonSlot | null = null
