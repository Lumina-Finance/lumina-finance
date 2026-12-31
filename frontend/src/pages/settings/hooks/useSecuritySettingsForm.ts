import { useState } from 'react'
import { ApiError } from '@/api/auth'
import { usePasskeys } from '@/api/passkeys'
import { useTotpStatus } from '@/api/two-factor'
import { useChangePassword } from '@/api/user'
import type { StepUpCredentials } from '@/components/two-factor/StepUpModal'
import { useActionFeedback } from '@/hooks/useActionFeedback'
import { buildLockoutWarning, getAttemptsRemaining } from '@/utils/lockoutWarning'
import { useEmailChangeForm } from '@/pages/settings/hooks/useEmailChangeForm'
import { getSecuritySaveBlockedReason } from '@/pages/settings/utils/emailChange'
import { getPasswordSaveBlockedReason } from '@/pages/settings/utils/passwordForm'
import { isNewPasswordValid } from '@/utils/passwordPolicy'

export interface PasswordFormState {
  currentPassword: string
  newPassword: string
  confirmPassword: string
}

const emptyPasswordForm: PasswordFormState = {
  currentPassword: '',
  newPassword: '',
  confirmPassword: '',
}

/**
 * Maps a change-password failure to a message that tells the user which field to fix
 *
 * The endpoint returns 401 when the current password is wrong and 422 when the new password fails the
 * policy, so those take their message from the status. A 409 shows the reason the server gives
 */
function getChangePasswordErrorMessage(error: unknown): string {
  if (error instanceof ApiError && error.status === 401) {
    // A wrong current password shares the login lockout, so warn how close it is to signing the user out
    const remaining = getAttemptsRemaining(error)
    const incorrect = 'Your current password is incorrect'
    return remaining !== null ? `${incorrect}. ${buildLockoutWarning(remaining)}` : incorrect
  }
  // Another change or a reset saved first, so the reason says which password to use now
  if (error instanceof ApiError && error.status === 409 && error.detail) {
    return error.detail
  }
  if (error instanceof ApiError && error.status === 422) {
    return 'Your new password does not meet the requirements'
  }
  return 'Failed to change password'
}

/**
 * Owns the Security card's drafts, the account email and the password change, with the validation,
 * mutation feedback, and save actions the card's one Save and Discard pair runs
 */
export function useSecuritySettingsForm({ savedEmail, hasPassword }: { savedEmail: string; hasPassword: boolean }) {
  const [passwordForm, setPasswordForm] = useState<PasswordFormState>(emptyPasswordForm)
  // Current password typed beside a new email was typed for that change, so it goes once the email is sent
  const email = useEmailChangeForm({
    savedEmail,
    hasPassword,
    onSent: () => setPasswordForm((form) => ({ ...form, currentPassword: '' })),
  })
  const changePassword = useChangePassword()
  const passwordFeedback = useActionFeedback()
  const totpStatus = useTotpStatus()
  const passkeys = usePasskeys()

  // Any active second factor gates a password change behind a step-up, so a passkey-only account is
  // protected the same as a TOTP one
  const hasSecondFactor = (totpStatus.data?.totp_enabled ?? false) || (passkeys.data?.length ?? 0) > 0
  const [isStepUpOpen, setIsStepUpOpen] = useState(false)

  const newPasswordValid = isNewPasswordValid(passwordForm.newPassword)
  const confirmMatches = passwordForm.confirmPassword === passwordForm.newPassword
  const currentPasswordFilled = passwordForm.currentPassword.length > 0

  // A password change starts with a new password. People often fill in Current password for an email
  // change too, so that alone never holds an email change off
  const isPasswordStarted = passwordForm.newPassword.length > 0 || passwordForm.confirmPassword.length > 0

  // A password form has no backend base to diff against, so any filled field counts as dirty, and
  // Discard clears a lone Current password
  const isPasswordDirty = currentPasswordFilled || isPasswordStarted
  const isPasswordPending = passwordFeedback.isPending || changePassword.isPending
  const canSavePassword =
    isPasswordDirty && !isPasswordPending && currentPasswordFilled && newPasswordValid && confirmMatches
  const passwordSaveBlockedReason = getPasswordSaveBlockedReason({
    currentPasswordFilled,
    newPasswordValid,
    confirmMatches,
  })
  const passwordSaveError = changePassword.isError ? getChangePasswordErrorMessage(changePassword.error) : null

  /**
   * Applies a single password field change to the draft
   */
  function setPasswordField<K extends keyof PasswordFormState>(key: K, value: string) {
    setPasswordForm((form) => ({ ...form, [key]: value }))
  }

  /**
   * Changes the password and clears the draft only after the change succeeds
   *
   * The optional credentials carry the second factor required when one is active, a passkey or a code
   */
  async function submitPasswordChange(credentials?: StepUpCredentials) {
    await passwordFeedback.run(async () => {
      await changePassword.mutateAsync({
        current_password: passwordForm.currentPassword,
        new_password: passwordForm.newPassword,
        code: credentials?.code,
        passkey: credentials?.passkey,
      })
      setPasswordForm(emptyPasswordForm)
      setIsStepUpOpen(false)
    })
  }

  /**
   * Saves directly, or opens the step-up modal first when a second factor is active
   */
  async function handleSavePassword() {
    if (!canSavePassword) return

    if (hasSecondFactor) {
      setIsStepUpOpen(true)
      return
    }

    try {
      await submitPasswordChange()
    } catch {
      // Mutation errors surface through the pane-level save error text
    }
  }

  /**
   * Completes the password change from the step-up modal, keeping the failure on the modal so the
   * pane does not show a misleading current-password error
   */
  async function verifyPasswordStepUp(credentials: StepUpCredentials) {
    try {
      await submitPasswordChange(credentials)
    } catch (error) {
      changePassword.reset()
      throw error
    }
  }

  /**
   * Dismisses the step-up modal without changing the password
   */
  function closeStepUp() {
    setIsStepUpOpen(false)
  }

  /**
   * Clears the password draft and the last failure without contacting the backend
   */
  function handleDiscardPassword() {
    changePassword.reset()
    setPasswordForm(emptyPasswordForm)
  }

  // The card's one Save and Discard act on whichever draft is changed. Both changed at once is held off,
  // since each asks to confirm it's the user, so they go one at a time
  const isSecurityDirty = isPasswordDirty || email.isDirty
  const isSecurityPending = isPasswordPending || email.isPending
  const canSaveSecurity = email.isDirty ? email.canSave && !isPasswordStarted : canSavePassword
  const securitySaveBlockedReason = getSecuritySaveBlockedReason({
    emailDirty: email.isDirty,
    passwordStarted: isPasswordStarted,
    passwordDirty: isPasswordDirty,
    emailDraft: email.draft,
    hasPassword,
    linkedProviderCount: email.reauth.linkedProviderCount,
    passwordReason: passwordSaveBlockedReason,
    emailPausedReason: email.pausedReason,
  })
  const securitySaveStatus = passwordFeedback.status !== 'idle' ? passwordFeedback.status : email.status

  // Which of the rows holding the email and password fields are open. Kept with the drafts, so a row still
  // holding one is open again when the user comes back from another part of Settings
  const [openRows, setOpenRows] = useState({ email: false, password: false })
  // A refused email keeps its field in view, so the reason is never hidden
  if (email.error !== null && !openRows.email) setOpenRows((rows) => ({ ...rows, email: true }))

  // A save closes the rows once its button has shown that it went through
  const [lastSaveStatus, setLastSaveStatus] = useState(securitySaveStatus)
  if (securitySaveStatus !== lastSaveStatus) {
    setLastSaveStatus(securitySaveStatus)
    if (lastSaveStatus === 'success' && !isSecurityDirty) setOpenRows({ email: false, password: false })
  }

  /**
   * Opens or closes the fields of the Email or Password row
   */
  function toggleRow(row: keyof typeof openRows) {
    setOpenRows((rows) => ({ ...rows, [row]: !rows[row] }))
  }

  /**
   * Saves the changed draft, the email or the password
   */
  function handleSaveSecurity() {
    if (!canSaveSecurity) return
    if (email.isDirty) {
      email.save()
    } else {
      void handleSavePassword()
    }
  }

  /**
   * Clears both drafts and closes their rows without contacting the backend
   */
  function handleDiscardSecurity() {
    handleDiscardPassword()
    email.discard()
    setOpenRows({ email: false, password: false })
  }

  return {
    passwordForm,
    setPasswordField,
    newPasswordValid,
    confirmMatches,
    email,
    openRows,
    toggleRow,
    isSecurityDirty,
    isSecurityPending,
    canSaveSecurity,
    securitySaveBlockedReason,
    passwordSaveError,
    securitySaveStatus,
    handleSaveSecurity,
    handleDiscardSecurity,
    isStepUpOpen,
    verifyPasswordStepUp,
    closeStepUp,
  }
}
