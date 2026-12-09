/**
 * Puts a model's suggestion into a prompt. The suggestion is plain text: it replaces the selected range, or goes on
 * a new line right after it. If the text under the range is no longer what was selected (it was edited meanwhile), the
 * suggestion goes at the end instead of overwriting something else.
 */
export function applySuggestion(value: string, suggestion: { original: string; start: number; end: number; text: string }, mode: 'replace' | 'append'): string {
  const { original, start, end, text } = suggestion
  const intact = value.slice(start, end) === original
  if (!intact) return `${value}${value.endsWith('\n') || value === '' ? '' : '\n'}${text}`
  if (mode === 'replace') return value.slice(0, start) + text + value.slice(end)
  return `${value.slice(0, end)}\n${text}${value.slice(end)}`
}
