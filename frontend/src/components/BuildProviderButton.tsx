import { useAppDarkMode } from '@/hooks/useAppDarkMode'
import { SignInProviderButtons, type SignInProviderButtonProps } from '@/slots/signInProviderButton'

/**
 * Draws a provider's sign-in button from the build, in the theme the page is showing. Callers draw it only
 * for a provider the slot's `draws` claims, and keep every other behaviour around it as their own
 */
export function BuildProviderButton(props: Omit<SignInProviderButtonProps, 'theme'>) {
  const isDark = useAppDarkMode()
  if (!SignInProviderButtons) return null

  return <SignInProviderButtons.Button {...props} theme={isDark ? 'dark' : 'light'} />
}
