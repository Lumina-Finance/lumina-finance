import { KeyRound, ShieldCheck } from 'lucide-react'
import { PendingLabel } from '@/components/loading/PendingLabel'
import { DisabledReasonButton } from '@/components/tooltips/DisabledReasonButton'
import { useId, useState, type FormEvent, type MouseEvent, type ReactNode } from 'react'
import type { AuthenticationResponseJSON } from '@simplewebauthn/browser'
import { ApiError } from '@/api/auth/errors'
import { requestPasskeyStepUpAssertion, usePasskeyConfig, usePasskeys } from '@/api/passkeys'
import { useTotpStatus } from '@/api/two-factor'
import { OtpInput, OTP_LENGTH } from '@/components/OtpInput'
import { AcknowledgementGroup } from '@/components/forms/AcknowledgementGroup'
import { getAcknowledgementItemId, getAcknowledgementProblem } from '@/components/forms/acknowledgement'
import { FieldLabelRow } from '@/components/forms/FieldLabelRow'
import { FormError } from '@/components/forms/FormError'
import { useRefusedSubmit } from '@/hooks/useRefusedSubmit'
import { StepTransition } from '@/components/two-factor/StepTransition'
import { ModalContentFooter, ModalContentPanel } from '@/components/modal/ContentPanel'
import { MODAL_TITLE_CLASS_NAME } from '@/components/modal/Rail'
import type { ModalLevel } from '@/components/modal/Shell'
import { WarningCallout } from '@/components/WarningCallout'
import { useAuth } from '@/hooks/useAuth'
import { buildLockoutWarning, describeStepUpFailure, getAttemptsRemaining } from '@/utils/lockoutWarning'
import { isPasskeyCeremonyCancelled } from '@/utils/passkeyErrors'
import { assessPasskeySupport } from '@/utils/passkeySupport'
import { markRecoveryIntent } from '@/utils/recoveryIntent'
import { delayToMinimum, MFA_LOADING_MIN_MS } from '@/utils/timing'
import { onUserPress } from '@/utils/userPress'

export interface StepUpCredentials {
  /** Empty when the modal does not collect a password */
  password: string
  /** A current TOTP code, when verifying by authenticator */
  code?: string
  /** A passkey assertion, when verifying by passkey */
  passkey?: AuthenticationResponseJSON
}

interface StepUpModalProps {
  open: boolean
  title: string
  description: string
  /** Collects the current password on a first step, for actions the backend re-checks it on */
  requirePassword?: boolean
  /** Confirm button text, defaulting to a neutral verify label */
  confirmLabel?: string
  /** Styles the confirm button as destructive, for actions like turning two-factor off */
  danger?: boolean
  /**
   * Puts the confirm button first and Cancel last, for an action that ends something, such as old recovery codes
   * no longer working. On by default for a destructive action. A step that also offers Back ignores it, since its
   * confirm then spans the footer's top row
   */
  actionFirst?: boolean
  /** Offer a passkey as the step-up factor, preferred over a code when the user has a usable one */
  allowPasskey?: boolean
  /** Show the recovery escape that signs out so a lost factor can be reset by a recovery sign-in */
  allowRecoveryReset?: boolean
  /** Set to stacked where this opens over the multi-factor modal rather than straight from a page */
  level?: ModalLevel
  onClose: () => void
  /** Performs the action with the entered credentials, rejecting on a bad factor so the modal can retry */
  onVerify: (credentials: StepUpCredentials) => Promise<void>
  /**
   * What the modal turns into once the check has passed and the action is still running, such as an
   * export's progress, or null while the check is on screen
   */
  replacement?: StepUpReplacement | null
}

/** The content an identity check turns into while the action it allowed runs */
export interface StepUpReplacement {
  /** Shown in place of the check's title, naming what now runs */
  title: string
  /** Read above the title and beside the rail's icon in place of Verify, since the check is over */
  eyebrow: string
  /** Shown in the rail in place of the check's shield */
  RailIcon: typeof ShieldCheck
  /** Shown in place of the check's fields and buttons, with a footer of its own */
  body: ReactNode
  /** Runs when the person closes the modal, and ends the action */
  onClose: () => void
}

const GENERIC_STEP_UP_ERROR = 'That did not work. Check your details and try again.'

const STEP_UP_FIELDS = ['password', 'code', 'acknowledgements'] as const
const RECOVERY_ACK_KEY = 'recovery'

/**
 * Re-verifies a current second factor before a sensitive action across two steps: the password first,
 * then the factor. The split gives a just-used authenticator code time to roll over so it is not
 * rejected as a replay. A passkey is offered first when the user has one, with a TOTP code as the
 * fallback. A recovery code is never accepted: losing every factor is handled by the recovery escape,
 * which signs out so the user resets through a recovery sign-in. The parent closes the modal by
 * flipping `open` once onVerify resolves
 */
export function StepUpModal({
  open,
  title,
  description,
  requirePassword = false,
  confirmLabel = 'Verify',
  danger = false,
  actionFirst = danger,
  allowPasskey = false,
  allowRecoveryReset = false,
  level = 'page',
  onClose,
  onVerify,
  replacement = null,
}: StepUpModalProps) {
  const { logout } = useAuth()
  const passkeys = usePasskeys()
  const passkeyConfig = usePasskeyConfig()
  const totpStatus = useTotpStatus()
  const [password, setPassword] = useState('')
  const [otp, setOtp] = useState('')
  // Counts refused codes, so the code boxes remount focused on the first one: a disabled input drops
  // focus while the code is checked, and the user's next digit should land without a click
  const [refusedCodes, setRefusedCodes] = useState(0)
  const [error, setError] = useState('')
  // Holds the attempts left before the lockout after a failed try, shown as a callout so the user is
  // warned before the entry that signs them out everywhere
  const [lockoutRemaining, setLockoutRemaining] = useState<number | null>(null)
  const [verifyingPath, setVerifyingPath] = useState<'code' | 'passkey' | null>(null)
  const [confirmingReset, setConfirmingReset] = useState(false)
  const [recoveryAcknowledged, setRecoveryAcknowledged] = useState(false)
  const [resetting, setResetting] = useState(false)
  const [step, setStep] = useState<'password' | 'factor'>(requirePassword ? 'password' : 'factor')

  // Tracks which control is in flight so only the invoked button shows a spinner, while either path
  // disables both
  const verifying = verifyingPath !== null

  // Only offer a passkey when the origin can run a ceremony and the user actually has one to present
  const passkeySupported = passkeyConfig.data ? assessPasskeySupport(passkeyConfig.data.rp_id).supported : false
  const canUsePasskey = allowPasskey && passkeySupported && (passkeys.data?.length ?? 0) > 0

  // Show the authenticator code path unless a passkey is the only usable factor, so a passkey-only or
  // a TOTP-only account is offered just its own option
  const totpEnabled = totpStatus.data?.totp_enabled ?? false
  const showCodeEntry = totpEnabled || !canUsePasskey

  // Adding a first factor has nothing to present, so once the factor queries resolve with none the
  // password alone authorizes it and the modal skips the factor step entirely
  const factorsResolved = !passkeys.isLoading && !totpStatus.isLoading
  const hasFactor = (passkeys.data?.length ?? 0) > 0 || totpEnabled
  const passwordOnly = requirePassword && factorsResolved && !hasFactor
  const canSubmitCode = otp.length === OTP_LENGTH
  // Shrink the confirm control to a spinner circle while its own path verifies, matching the app's
  // other loading buttons
  // A stacked step-up can open over another, so each form's id is its own
  const codeFormId = useId()
  const passwordId = useId()
  const codeId = useId()
  const ackGroupId = useId()
  // Each step asks for its own input, so only the step on screen can have a problem
  const refusal = useRefusedSubmit(
    {
      password: step === 'password' && !confirmingReset && !password ? 'Enter your password' : undefined,
      code:
        step === 'factor' && !confirmingReset && showCodeEntry && !canSubmitCode ? 'Enter the full code' : undefined,
      acknowledgements: confirmingReset ? getAcknowledgementProblem([recoveryAcknowledged]) : undefined,
    },
    STEP_UP_FIELDS,
    {
      password: passwordId,
      code: codeId,
      acknowledgements: getAcknowledgementItemId(ackGroupId, RECOVERY_ACK_KEY),
    },
  )

  /**
   * Clears the transient inputs so the modal opens clean next time
   */
  const reset = () => {
    refusal.reset()
    setPassword('')
    setOtp('')
    setRefusedCodes(0)
    setError('')
    setLockoutRemaining(null)
    setConfirmingReset(false)
    setRecoveryAcknowledged(false)
    setResetting(false)
    setStep(requirePassword ? 'password' : 'factor')
  }

  /**
   * Runs the supplied action with the minimum delay and shared error handling, so a failure does not
   * time how long the checks took and a cancelled passkey prompt stays silent. The path drives which
   * button shows a spinner
   */
  const runStepUp = async (path: 'code' | 'passkey', action: () => Promise<void>) => {
    setError('')
    setLockoutRemaining(null)
    setVerifyingPath(path)
    const start = Date.now()
    try {
      await action()
      await delayToMinimum(start, MFA_LOADING_MIN_MS)
      reset()
    } catch (stepUpError) {
      await delayToMinimum(start, MFA_LOADING_MIN_MS)
      // A credential 401 never says whether the password or the factor was wrong, to deny a brute-force
      // oracle, so return to the password step and show one neutral message with the countdown rather
      // than blaming the factor on the step where it was typed
      const remaining = getAttemptsRemaining(stepUpError)
      if (remaining !== null) {
        setError(describeStepUpFailure(path, passwordOnly))
        setLockoutRemaining(remaining)
        if (requirePassword) setStep('password')
      } else if (stepUpError instanceof ApiError && stepUpError.status === 409 && stepUpError.detail) {
        // The action itself was refused, such as removing the factor bank sync relies on, so its reason is shown
        setError(stepUpError.detail)
      } else if (!isPasskeyCeremonyCancelled(stepUpError)) {
        setError(GENERIC_STEP_UP_ERROR)
      }
      setOtp('')
      if (path === 'code') setRefusedCodes((count) => count + 1)
    } finally {
      setVerifyingPath(null)
    }
  }

  /**
   * Advances from the password step to the factor step. The action itself only runs once the factor is
   * verified, so a wrong password surfaces there rather than here
   */
  const handleContinue = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()

    // Password managers auto-submit by calling click(), which fires an untrusted event, so the prompt
    // only advances on a real user press
    if (!event.isTrusted) return
    if (!refusal.guard()) return
    setError('')
    setLockoutRemaining(null)

    // With no factor to present the password alone completes the action, so a wrong password surfaces
    // here rather than on a factor step that would never appear
    if (passwordOnly) {
      void runStepUp('code', () => onVerify({ password }))
      return
    }
    refusal.reset()
    setStep('factor')
  }

  /**
   * Submitting the factor form confirms the action. A password manager that autofills and auto-submits
   * fires an untrusted event, which is ignored so the confirm only runs on a real user press
   */
  const handleSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    if (!event.isTrusted) return
    if (verifying || !refusal.guard()) return
    void runStepUp('code', () => onVerify({ password, code: otp }))
  }

  const handlePasskeyVerify = (event: MouseEvent<HTMLButtonElement>) => {
    // A password manager auto-clicking this fires an untrusted event, which must not launch a ceremony
    if (!event.isTrusted || verifying) return
    void runStepUp('passkey', async () => {
      const assertion = await requestPasskeyStepUpAssertion()
      await onVerify({ password, passkey: assertion })
    })
  }

  /**
   * Signs out so the user can reset a lost factor through a recovery sign-in, guarding against a
   * double-click while the request is in flight
   */
  const handleRecoveryReset = async (event: MouseEvent<HTMLButtonElement>) => {
    // A password manager auto-clicking this fires an untrusted event, which must not sign the user out
    if (!event.isTrusted || resetting || !refusal.guard()) return
    setResetting(true)
    const start = Date.now()
    try {
      // Flag the recovery intent so the login page opens in recovery mode once the session ends
      markRecoveryIntent()
      // Hold the spinner for the shared minimum so the action does not flash before the sign-out
      await delayToMinimum(start, MFA_LOADING_MIN_MS)
      await logout()
    } catch {
      setResetting(false)
    }
  }

  /**
   * Resets the inputs as the modal closes
   */
  const handleClose = () => {
    reset()
    onClose()
  }

  // A lockout countdown pairs with the failure message in one callout, so the neutral "password or
  // factor" reminder and the attempts left are shown together rather than one hiding the other. Announced
  // as it appears, since focus stays in the field the person was typing in
  const feedback =
    lockoutRemaining !== null ? (
      <div role="alert">
        <WarningCallout>
          {error ? `${error} ${buildLockoutWarning(lockoutRemaining)}` : buildLockoutWarning(lockoutRemaining)}
        </WarningCallout>
      </div>
    ) : (
      <FormError message={error} className="text-center" />
    )

  /**
   * The way out of every step, held off while a check runs, as the close button is
   */
  const renderCancel = (widthClassName: string) => (
    <button
      type="button"
      className={`app-secondary-button ${widthClassName}`}
      onClick={handleClose}
      disabled={verifying || resetting}
    >
      Cancel
    </button>
  )
  const cancelButton = renderCancel('w-full sm:w-auto')

  /**
   * Lays a footer out with halves on a phone, then its two buttons at either edge. Cancel comes first and
   * the primary last. A button that removes or ends something comes first instead, with Cancel last
   */
  const footerRow = (primary: ReactNode, { leadsWithAction }: { leadsWithAction: boolean }) => (
    <div className="grid grid-cols-2 gap-3 sm:flex sm:justify-between">
      {leadsWithAction ? (
        <>
          {primary}
          {cancelButton}
        </>
      ) : (
        <>
          {cancelButton}
          {primary}
        </>
      )}
    </div>
  )

  /**
   * A footer button's look: its label's width from sm, shrinking to a spinner circle while it runs
   */
  const footerButtonClass = (tone: 'primary' | 'danger', pending: boolean) =>
    `${tone === 'danger' ? 'app-danger-button' : 'app-primary-button'} ${pending ? 'app-primary-button-loading justify-self-center sm:justify-self-auto' : 'w-full sm:w-auto'}`

  /**
   * The look of a footer's action that spans a two-column row at every width, above Back and Cancel
   */
  const fullWidthButtonClass = (tone: 'primary' | 'danger', pending: boolean) =>
    `${tone === 'danger' ? 'app-danger-button' : 'app-primary-button'} col-span-2 ${pending ? 'app-primary-button-loading justify-self-center' : 'w-full'}`

  /**
   * Returns from the code step to the password step, dropping the typed password so it is not held while the
   * user is away
   */
  const backToPassword = (
    <button
      type="button"
      onClick={onUserPress(() => {
        refusal.reset()
        setStep('password')
        setPassword('')
        setOtp('')
        setError('')
        setLockoutRemaining(null)
      })}
      disabled={verifying}
      className="app-secondary-button w-full"
    >
      Back
    </button>
  )

  return (
    <ModalContentPanel
      open={open}
      onClose={replacement ? replacement.onClose : handleClose}
      closeDisabled={replacement ? false : verifying || resetting}
      titleId="step-up-title"
      level={level}
      RailIcon={replacement ? replacement.RailIcon : ShieldCheck}
      railLabel={replacement ? replacement.eyebrow : 'Verify'}
      phoneHeader
      closeAtEveryWidth
    >
      <StepTransition
        fillPhone
        stepKey={replacement ? 'replacement' : confirmingReset ? 'reset' : step}
        header={
          <div className="flex flex-col gap-1 max-[1049px]:gap-5">
            {/* Room on the right of the title for the close button. On wide screens the button sits beside it */}
            <div className="app-modal-phone-header min-[1050px]:pr-10">
              <p
                className="app-modal-phone-eyebrow mb-2 text-xs font-semibold uppercase"
                style={{ color: 'var(--app-accent)' }}
              >
                {replacement ? replacement.eyebrow : 'Verify'}
              </p>
              <h3 id="step-up-title" className={MODAL_TITLE_CLASS_NAME}>
                {replacement ? replacement.title : title}
              </h3>
            </div>
            {!replacement && (
              <p className="text-sm" style={{ color: 'var(--app-text-muted)' }}>
                {confirmingReset
                  ? "You'll be signed out everywhere and can set up a new factor after signing in with a recovery code."
                  : description}
              </p>
            )}
          </div>
        }
      >
        {replacement ? (
          replacement.body
        ) : confirmingReset ? (
          <div className="flex flex-col gap-5 max-[1049px]:flex-1">
            <WarningCallout>
              This removes all your authenticators and passkeys and signs you out everywhere. You'll sign back in with a
              recovery code, then set up a new factor.
            </WarningCallout>
            <AcknowledgementGroup
              groupId={ackGroupId}
              heading="Before you sign out"
              error={refusal.errors.acknowledgements}
              errorId={`${ackGroupId}-error`}
              disabled={resetting}
              items={[
                {
                  key: RECOVERY_ACK_KEY,
                  label: "I have a recovery code and understand I'll need one to sign back in",
                  checked: recoveryAcknowledged,
                  onChange: setRecoveryAcknowledged,
                  multiline: true,
                },
              ]}
            />
            {/* Three buttons don't fit one row of the compact dialogue, so at every width Sign out to recover
                takes the full width on top. Back returns to the code step and Cancel closes the check, in
                halves on the row under it */}
            <ModalContentFooter>
              <div className="grid grid-cols-2 gap-3">
                <DisabledReasonButton
                  onClick={handleRecoveryReset}
                  disabled={resetting}
                  disabledReason={resetting ? undefined : refusal.blockedReason}
                  className={fullWidthButtonClass('danger', resetting)}
                >
                  <PendingLabel pending={resetting} name="Sign out to recover">
                    Sign out to recover
                  </PendingLabel>
                </DisabledReasonButton>
                <button
                  type="button"
                  onClick={onUserPress(() => {
                    refusal.reset()
                    setConfirmingReset(false)
                  })}
                  disabled={resetting}
                  className="app-secondary-button w-full"
                >
                  Back
                </button>
                {renderCancel('w-full')}
              </div>
            </ModalContentFooter>
          </div>
        ) : step === 'password' ? (
          <form onSubmit={handleContinue} className="flex flex-col gap-5 max-[1049px]:flex-1">
            <div>
              <FieldLabelRow
                label="Current password"
                htmlFor={passwordId}
                error={refusal.errors.password}
                errorId={`${passwordId}-error`}
              >
                <input
                  id={passwordId}
                  className={`app-input w-full ${refusal.errors.password ? 'app-input-error' : ''}`}
                  type="password"
                  autoComplete="current-password"
                  value={password}
                  onChange={(event) => setPassword(event.target.value)}
                  aria-invalid={refusal.errors.password ? true : undefined}
                  aria-describedby={refusal.errors.password ? `${passwordId}-error` : undefined}
                  autoFocus
                />
              </FieldLabelRow>
            </div>
            {feedback}
            <ModalContentFooter>
              {/* With no factor to present this step runs the action, so its button takes the action's side */}
              {passwordOnly
                ? footerRow(
                    <DisabledReasonButton
                      type="submit"
                      disabled={verifying}
                      disabledReason={verifying ? undefined : refusal.blockedReason}
                      className={footerButtonClass(danger ? 'danger' : 'primary', verifyingPath === 'code')}
                    >
                      <PendingLabel pending={verifyingPath === 'code'} name={confirmLabel}>
                        {confirmLabel}
                      </PendingLabel>
                    </DisabledReasonButton>,
                    { leadsWithAction: actionFirst },
                  )
                : footerRow(
                    <DisabledReasonButton
                      type="submit"
                      disabledReason={refusal.blockedReason}
                      className={footerButtonClass('primary', false)}
                    >
                      Continue
                    </DisabledReasonButton>,
                    { leadsWithAction: false },
                  )}
            </ModalContentFooter>
          </form>
        ) : (
          <div className="flex flex-col gap-5 max-[1049px]:flex-1">
            <form id={codeFormId} onSubmit={handleSubmit} className="space-y-5">
              {canUsePasskey && (
                <div className="flex justify-center">
                  <button
                    type="button"
                    onClick={handlePasskeyVerify}
                    disabled={verifying}
                    className={`app-primary-button ${verifyingPath === 'passkey' ? 'app-primary-button-loading' : 'flex w-full items-center justify-center gap-2'}`}
                  >
                    <PendingLabel pending={verifyingPath === 'passkey'} name="Verify with a passkey" className="gap-2">
                      <KeyRound size={16} aria-hidden />
                      Verify with a passkey
                    </PendingLabel>
                  </button>
                </div>
              )}

              {canUsePasskey && showCodeEntry && (
                <p className="text-center text-sm" style={{ color: 'var(--app-text-muted)' }}>
                  or enter a code from your authenticator app
                </p>
              )}

              {showCodeEntry && (
                <div>
                  <FieldLabelRow
                    label="One-time code"
                    htmlFor={codeId}
                    error={refusal.errors.code}
                    errorId={`${codeId}-error`}
                  >
                    <OtpInput
                      key={refusedCodes}
                      id={codeId}
                      value={otp}
                      onChange={setOtp}
                      disabled={verifying}
                      autoFocus={!canUsePasskey || refusedCodes > 0}
                      hasError={!!refusal.errors.code}
                      errorId={`${codeId}-error`}
                    />
                  </FieldLabelRow>
                </div>
              )}

              {feedback}
            </form>

            {/* The link sits outside the form so a password manager's autofill-and-submit cannot land on it */}
            {allowRecoveryReset && (
              <button
                type="button"
                onClick={onUserPress(() => {
                  refusal.reset()
                  setConfirmingReset(true)
                })}
                disabled={verifying}
                className="mx-auto block text-center text-sm font-medium underline underline-offset-2"
                style={{ color: 'var(--app-text-muted)' }}
              >
                Lost your authenticator?
              </button>
            )}

            <ModalContentFooter>
              {/* The confirm submits the form above from the footer outside it. A passkey alone verifies from its
                  own button above, so the footer then holds only the ways out. With Back as well, three buttons
                  don't fit one row of the compact dialogue, so the confirm takes the full width on top, with Back
                  and Cancel in halves under it */}
              {showCodeEntry && requirePassword ? (
                <div className="grid grid-cols-2 gap-3">
                  <DisabledReasonButton
                    type="submit"
                    form={codeFormId}
                    disabled={verifying}
                    disabledReason={verifying ? undefined : refusal.blockedReason}
                    className={fullWidthButtonClass(danger ? 'danger' : 'primary', verifyingPath === 'code')}
                  >
                    <PendingLabel pending={verifyingPath === 'code'} name={confirmLabel}>
                      {confirmLabel}
                    </PendingLabel>
                  </DisabledReasonButton>
                  {backToPassword}
                  {renderCancel('w-full')}
                </div>
              ) : showCodeEntry ? (
                footerRow(
                  <DisabledReasonButton
                    type="submit"
                    form={codeFormId}
                    disabled={verifying}
                    disabledReason={verifying ? undefined : refusal.blockedReason}
                    className={footerButtonClass(danger ? 'danger' : 'primary', verifyingPath === 'code')}
                  >
                    <PendingLabel pending={verifyingPath === 'code'} name={confirmLabel}>
                      {confirmLabel}
                    </PendingLabel>
                  </DisabledReasonButton>,
                  { leadsWithAction: actionFirst },
                )
              ) : requirePassword ? (
                <div className="grid grid-cols-2 gap-3">
                  {backToPassword}
                  {renderCancel('w-full')}
                </div>
              ) : (
                <div className="flex justify-center">{renderCancel('w-full')}</div>
              )}
            </ModalContentFooter>
          </div>
        )}
      </StepTransition>
    </ModalContentPanel>
  )
}
