import { useState, type KeyboardEvent } from 'react'
import { holdsMinus } from '@/utils/moneyInput'

/**
 * Holds the text of a field for a balance or value that is zero or higher
 *
 * The field refuses text holding a minus and keeps what it had, so whether the last refused text held one is
 * kept here for the form to say why
 *
 * @param initialText - What the field starts with
 */
export function useBalanceText(initialText: string) {
  const [text, setText] = useState(initialText)
  const [typedMinus, setTypedMinus] = useState(false)

  const change = (value: string, typed?: string) => {
    // Settling on blur reports no typed text and leaves the message as it was
    if (typed !== undefined) setTypedMinus(holdsMinus(typed))
    setText(value)
  }

  // Deleting in a field the refused text left empty changes no text, so no change arrives to clear
  // the message, yet it is still the person taking the minus back
  const handleKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === 'Backspace' || event.key === 'Delete') setTypedMinus(false)
  }

  return { text, typedMinus, change, handleKeyDown }
}
