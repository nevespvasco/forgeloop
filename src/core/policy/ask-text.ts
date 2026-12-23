/**
 * The text of a tool call a person is asked about (ADR-0034). It is never cut: the policy judges the text as it was sent, the person
 * sees all of it, and a text too long to be read is refused without asking.
 */

/** The longest text of a tool call that is put before a person. A longer one is refused, never shortened. */
export const MAX_ASK_TEXT = 20_000

/** Control characters but tab and newline, line separators, and every invisible format character (zero-width, bidirectional, tags): what can hide or reorder text. */
// eslint-disable-next-line no-control-regex
const HIDDEN = /[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u2028\u2029\p{Cf}]/gu

/** The text as it is shown and recorded: whole, on its own lines, with each hidden character replaced by a visible mark. Never judge this one. */
export function shownAskText(text: string): string {
  return text.replace(/\r\n/g, '\n').replace(HIDDEN, '\ufffd')
}
