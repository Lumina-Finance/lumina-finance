/**
 * Carries the sentence of a refused session renewal to the sign-in screen
 *
 * A refused renewal ends the session, and the app returns to the sign-in screen through its own
 * redirect. That redirect carries no state, so the renewal leaves its sentence here for the sign-in
 * screen to read once. It lives in memory only, so a reload of the sign-in screen no longer shows it
 */
let notice: string | null = null

export function noteSignInRefused(sentence: string) {
  notice = sentence
}

/** The sentence to show, without clearing it, so a render React throws away reads it too */
export function readSignInRefusedNotice() {
  return notice
}

/** Clears the sentence once the sign-in screen has shown it */
export function clearSignInRefusedNotice() {
  notice = null
}
