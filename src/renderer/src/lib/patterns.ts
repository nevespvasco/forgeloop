/**
 * Splits what was typed into an Include or Exclude box into one pattern each: commas and new lines separate patterns,
 * except inside braces (`*.{ts,tsx}` is one glob). Blanks and repeats are dropped, order is kept.
 */
export function splitPatterns(text: string): string[] {
  const parts: string[] = []
  let current = ''
  let depth = 0
  for (const char of text) {
    if (char === '{') depth++
    else if (char === '}') depth = Math.max(0, depth - 1)
    if ((char === ',' || char === '\n') && depth === 0) {
      parts.push(current)
      current = ''
    } else {
      current += char
    }
  }
  parts.push(current)
  const seen = new Set<string>()
  for (const part of parts) {
    const pattern = part.trim()
    if (pattern) seen.add(pattern)
  }
  return [...seen]
}
