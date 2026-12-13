import type { UpdateProfilePayload } from '@/api/user'
import type { DateFormatSetting } from '@/utils/dateFormat'

export interface ProfileFormState {
  first_name: string
  last_name: string
  tz: string
  base_currency: string
  date_format: DateFormatSetting
}

/** The saved profile fields the form edits */
export type SavedProfile = {
  first_name: string
  last_name: string | null
  tz: string
  base_currency: string
  date_format: DateFormatSetting
}

// last_name is stored as "" in the form so the input stays controlled; save
// translates it back to null when clearing the backend column
/**
 * Builds the editable profile form state from the saved user record
 */
export function profileFormFromUser(user: SavedProfile): ProfileFormState {
  return {
    first_name: user.first_name,
    last_name: user.last_name ?? '',
    tz: user.tz,
    base_currency: user.base_currency,
    date_format: user.date_format,
  }
}

/**
 * Compares the controlled profile form against the saved profile
 */
export function isProfileFormDirty(profileForm: ProfileFormState, user: SavedProfile): boolean {
  return (
    profileForm.first_name !== user.first_name ||
    (profileForm.last_name === '' ? null : profileForm.last_name) !== user.last_name ||
    profileForm.tz !== user.tz ||
    profileForm.base_currency !== user.base_currency ||
    profileForm.date_format !== user.date_format
  )
}

/**
 * Builds the minimal profile patch while translating blank last names back to null
 */
export function getProfilePatch(profileForm: ProfileFormState, user: SavedProfile): UpdateProfilePayload {
  const patch: UpdateProfilePayload = {}
  if (profileForm.first_name !== user.first_name) patch.first_name = profileForm.first_name.trim()

  const nextLastName = profileForm.last_name === '' ? null : profileForm.last_name
  if (nextLastName !== user.last_name) patch.last_name = nextLastName
  if (profileForm.tz !== user.tz) patch.tz = profileForm.tz
  if (profileForm.base_currency !== user.base_currency) patch.base_currency = profileForm.base_currency
  if (profileForm.date_format !== user.date_format) patch.date_format = profileForm.date_format

  return patch
}
