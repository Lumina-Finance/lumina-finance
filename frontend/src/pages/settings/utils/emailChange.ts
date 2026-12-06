import { getEmailAddressError } from '@/utils/emailAddress'
import { getEndOtherSessionsBlockedReason } from '@/pages/settings/utils/endOtherSessions'

/**
 * Whether the Email field holds an address other than the saved one
 *
 * A draft that reads the same as the saved address, or that only adds spaces around it, is not a
 * change. The draft is null until the field is edited
 */
export function isEmailDraftDirty(draft: string | null, savedEmail: string): boolean {
  return draft !== null && draft.trim() !== savedEmail
}

/**
 * The message shown once a confirmation email is on its way. The address stays as it was until the user
 * uses the link
 */
export function getEmailChangeSentMessage(address: string): string {
  return `We've sent a confirmation email to ${address}. Please confirm your email using the link included in the email.`
}

/**
 * Says why Save is held off on the Security card, or nothing once it can run
 *
 * An email change and a password change each ask the user to confirm it's them, so they go one at a
 * time. A password change has started only once a new password is typed, since people often fill in
 * Current password for an email change too. A changed email also needs an address with the shape of one
 * and a way to confirm: a password or a linked sign-in provider
 */
export function getSecuritySaveBlockedReason({
  emailDirty,
  passwordStarted,
  passwordDirty,
  emailDraft,
  hasPassword,
  linkedProviderCount,
  passwordReason,
  emailPausedReason,
}: {
  emailDirty: boolean

  /** New password or its confirmation holds text */
  passwordStarted: boolean

  /** Any password field holds text, Current password included */
  passwordDirty: boolean
  emailDraft: string
  hasPassword: boolean
  linkedProviderCount: number | null
  passwordReason: string | undefined

  /** The server's sentence while it refuses another email change request. No edit to the draft fixes that */
  emailPausedReason?: string
}): string | undefined {
  if (emailDirty && emailPausedReason) return emailPausedReason
  if (emailDirty && passwordStarted) return 'Save the email and the password changes one at a time'
  if (emailDirty) {
    if (getEmailAddressError(emailDraft.trim())) return 'Enter a valid email address to save'
    return getEndOtherSessionsBlockedReason(hasPassword, linkedProviderCount)
  }
  return passwordDirty ? passwordReason : undefined
}
