/**
 * One reader for fenced code blocks in what a model writes (ADR-0114). Browser-safe, no imports.
 *
 * A model often proposes a whole Markdown file inside a block that is fenced with three backticks while the file
 * holds fenced blocks of its own. Strict CommonMark ends the outer block at the first bare fence, which cuts the
 * file short. So the scanner also tracks nesting: inside an open block, a line that opens a fence *with an info
 * string* (```ts) opens an inner block, and the next bare fence closes that inner block first. When this never
 * closes the outer block, the block is read again with the strict rule, so a model that opens an inner block and
 * forgets to close it gets what it got before. An inner block with no info string (a bare ```) cannot be told from a
 * closing fence: the outer block needs a longer fence for that, and the file proposal rule says so.
 *
 * This is for reading model output only. Text that is shown, sanitised or sent elsewhere keeps following CommonMark.
 */

export interface FenceBlock {
  /** The opening fence characters, for example "```" or "~~~~". */
  fence: string
  /** The text after the opening fence, trimmed (case kept). */
  info: string
  /** Index of the opening line. */
  start: number
  /** Index of the closing line; the last line when the block never closed. */
  end: number
  /** The lines between the fences, joined with newlines. */
  body: string
  /** False when the text ended before a closing fence. */
  closed: boolean
  /** True when the block closed only because inner blocks were tracked (strict reading would have cut it short). */
  recoveredNesting: boolean
}

export interface ScanOptions {
  /** Read at most this many characters (the rest is ignored). */
  maxChars?: number
}

const MAX_DEPTH = 8

interface FenceLine {
  mark: string
  length: number
  info: string
}

/** A line that is a fence: three or more backticks or tildes, then an info string. Read by hand: a pattern for it
 *  has a repeated fence next to a catch-all info string, which backtracks. */
function fenceLine(line: string): FenceLine | undefined {
  const text = line.trimStart()
  const mark = text[0]
  if (mark !== '`' && mark !== '~') return undefined
  let n = 0
  while (text[n] === mark) n++
  if (n < 3) return undefined
  const info = text.slice(n).trim()
  // A backtick fence's info string cannot hold a backtick: that is inline code, not a fence.
  if (mark === '`' && info.includes('`')) return undefined
  return { mark, length: n, info }
}

/** Every top-level fenced block in `text`, in order, in one pass over the lines. */
export function scanFences(text: string, options: ScanOptions = {}): FenceBlock[] {
  const lines = (options.maxChars !== undefined ? text.slice(0, options.maxChars) : text).split('\n')
  const blocks: FenceBlock[] = []
  let i = 0
  while (i < lines.length) {
    const open = fenceLine(lines[i] as string)
    if (!open) {
      i++
      continue
    }
    const start = i
    // Fences of inner blocks that are still open (lengths), and where strict CommonMark would have closed this block.
    const inner: number[] = []
    let strictEnd = -1
    let end = -1
    let j = i + 1
    for (; j < lines.length; j++) {
      const line = fenceLine(lines[j] as string)
      if (!line || line.mark !== open.mark) continue
      if (line.info === '') {
        if (strictEnd < 0 && line.length >= open.length) strictEnd = j
        const top = inner.length > 0 ? (inner[inner.length - 1] as number) : open.length
        if (line.length >= top) {
          if (inner.length === 0) {
            end = j
            break
          }
          inner.pop()
        }
      } else if (inner.length < MAX_DEPTH) inner.push(line.length)
    }
    const recovered = end >= 0
    if (!recovered && strictEnd >= 0) end = strictEnd
    const closed = end >= 0
    const last = closed ? end : lines.length - 1
    blocks.push({
      fence: open.mark.repeat(open.length),
      info: open.info,
      start,
      end: last,
      body: lines.slice(start + 1, closed ? end : lines.length).join('\n'),
      closed,
      recoveredNesting: recovered && strictEnd >= 0 && strictEnd < end
    })
    i = last + 1
  }
  return blocks
}
