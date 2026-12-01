export {
  ApiError,
  buildApiError,
  getSessionRestoreFailure,
  isAnsweredByApp,
  isRefreshAlreadyRotatedError,
  MAINTENANCE_MESSAGE,
  NO_EXPLANATION_MESSAGE,
  readRefusalSentence,
  type ApiFieldError,
} from '@/api/auth/errors'

export { SESSION_KEY } from '@/api/auth/session'

export { getAccessTokenExpiresAt } from '@/api/auth/tokenAge'

export type {
  AuthResponse,
  CompletedPasswordReset,
  ConfirmedEmailChange,
  ConfirmSignupPayload,
  ForgotPasswordPayload,
  LoginPayload,
  LoginResult,
  MfaRequiredResponse,
  MfaVerifyPayload,
  RegistrationStatus,
  ResetLinkStatus,
  ResetPasswordPayload,
  ResetPasswordResult,
  ResetPasswordVerifyPayload,
  SignupPayload,
  User,
} from '@/api/auth/types'

export {
  checkResetLink,
  confirmEmailChange,
  confirmSignup,
  fetchRegistrationStatus,
  forgotPassword,
  isMfaRequired,
  login,
  logout,
  refresh,
  resetPassword,
  restoreSession,
  signup,
  verifyMfa,
  verifyResetMfa,
} from '@/api/auth/requests'

export { useRegistrationStatus, useResetLinkCheck } from '@/api/auth/hooks'
