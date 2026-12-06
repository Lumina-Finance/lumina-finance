import { TRANSACTION_NOTES_MAX_LENGTH } from '@/api/transactions'

/** Notes read from a file, and whether they were cut to fit */
export interface CutNotes {
  notes: string | null
  isCut: boolean
}

/**
 * Cuts a row's notes to the most a transaction holds, keeping the start
 *
 * An import keeps a row whose notes run over and cuts them, because a transaction left out of an
 * account throws its balance and every later balance off by that amount, while a cut note only loses
 * words. Characters are counted as the API counts them, so an emoji is one and is never split
 *
 * @param notes - The notes the row is sent with
 * @param lead - Text the server writes ahead of the notes on its own line, as an export's description
 *   is. It counts toward the limit and is never cut here, so the notes give up the room it takes
 */
export function cutNotes(notes: string | null, lead: string | null = null): CutNotes {
  const leadLength = lead ? [...lead].length + 1 : 0
  if (notes === null) return { notes, isCut: lead !== null && [...lead].length > TRANSACTION_NOTES_MAX_LENGTH }

  const characters = [...notes]
  if (leadLength + characters.length <= TRANSACTION_NOTES_MAX_LENGTH) return { notes, isCut: false }

  // Trimmed after the cut, since the API refuses journal notes that end in a space or a line break
  const room = TRANSACTION_NOTES_MAX_LENGTH - leadLength
  const cut = room > 0 ? characters.slice(0, room).join('').trimEnd() : ''
  return { notes: cut || null, isCut: true }
}

/**
 * Counts the characters a row's note holds before any cut, the lead and the line break after it included,
 * so a row listed for a cut note can say how long that note is
 */
export function getNoteLength(notes: string | null, lead: string | null = null): number {
  const leadLength = lead ? [...lead].length : 0
  if (notes === null) return leadLength
  return leadLength + (lead ? 1 : 0) + [...notes].length
}
