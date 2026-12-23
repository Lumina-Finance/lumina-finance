/**
 * Splits a sentence into its words, each with the space around it, so joined they give the sentence back. A
 * comma or full stop ending a word is split off, so the word stays the same when only the mark changes
 */
export function splitWords(text: string): string[] {
  return text.match(/\s*\S+?(?=[.,]*(?:\s|$))\s*/g) ?? []
}

/**
 * Says for each word of a sentence whether it is new since the sentence before. The words kept are the longest
 * run found in both in the same order, so a word added early never makes a later copy of it look new. A comma or
 * full stop is kept only with the word it follows, so it never stands alone while that word fades
 */
export function findNewWords(before: string[], after: string[]): boolean[] {
  const old = before.map((word) => word.trim())
  const current = after.map((word) => word.trim())

  // How many words the rest of both sentences share, from each pair of places onwards
  const shared = Array.from({ length: old.length + 1 }, () => new Array<number>(current.length + 1).fill(0))
  for (let i = old.length - 1; i >= 0; i--) {
    for (let j = current.length - 1; j >= 0; j--) {
      shared[i][j] = old[i] === current[j] ? shared[i + 1][j + 1] + 1 : Math.max(shared[i + 1][j], shared[i][j + 1])
    }
  }

  let i = 0
  let lastKept = -1
  return current.map((word, j) => {
    while (i < old.length && old[i] !== word && shared[i + 1][j] === shared[i][j]) i++
    const found = i < old.length && old[i] === word ? i++ : -1
    const followsKept = lastKept !== -1 && found === lastKept + 1
    lastKept = found
    return found === -1 || (/^[.,]$/.test(word) && !followsKept)
  })
}
