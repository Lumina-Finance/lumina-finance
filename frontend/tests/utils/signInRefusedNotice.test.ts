/**
 * Guards the notice a refused session renewal leaves for the sign-in screen: it holds the refusal's
 * sentence until the sign-in screen clears it, so a reload of the sign-in screen never shows it again
 */
import { afterEach, expect, it } from 'vitest'
import { clearSignInRefusedNotice, noteSignInRefused, readSignInRefusedNotice } from '@/utils/signInRefusedNotice'

const PAUSED = 'This account is paused. Please try again later.'

afterEach(() => clearSignInRefusedNotice())

it('holds no sentence until a refusal leaves one, and none once the sign-in screen clears it', () => {
  expect(readSignInRefusedNotice()).toBeNull()

  noteSignInRefused(PAUSED)
  expect(readSignInRefusedNotice()).toBe(PAUSED)
  // Reading leaves it in place, so a render React throws away reads it too
  expect(readSignInRefusedNotice()).toBe(PAUSED)

  clearSignInRefusedNotice()
  expect(readSignInRefusedNotice()).toBeNull()
})
