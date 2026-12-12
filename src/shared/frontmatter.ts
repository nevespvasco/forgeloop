/**
 * A small, strict reader and writer for the YAML-like header of a Markdown note (ADR-0102). No YAML library: a note is
 * written by other people, so only a flat subset is understood and everything else is refused rather than guessed.
 *
 * Understood: `key: scalar`, `key: "quoted"`, `key: 'quoted'`, `key: [a, b]` and a block list (`key:` followed by
 * `- item` lines). Refused: nesting, anchors, multi-line scalars, duplicate keys, and anything over the caps below.
 * Zod-free, so the renderer may import it.
 */

export const FRONTMATTER_MAX_BYTES = 16 * 1024
export const FRONTMATTER_MAX_LINES = 200
export const FRONTMATTER_MAX_ITEMS = 50
export const FRONTMATTER_MAX_VALUE = 500
const MAX_LINE = 2_000

export type FrontmatterValue = string | string[]

/** Where a scalar's value sits in the text (offsets into the text without its BOM), so it can be replaced alone. */
interface Span {
  kind: 'scalar' | 'list'
  start: number
  end: number
  /** The line is `key:` with nothing after it, so a replacement needs a space first. */
  needsSpace: boolean
}

export interface Frontmatter {
  fields: Map<string, FrontmatterValue>
  /** Everything after the closing line. */
  body: string
  bom: boolean
  eol: '\n' | '\r\n'
  spans: Map<string, Span>
}

export type FrontmatterResult = { ok: true; frontmatter: Frontmatter } | { ok: false; reason: 'none' | 'invalid'; message: string }

export class FrontmatterError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'FrontmatterError'
  }
}

const KEY = /^[A-Za-z0-9_][A-Za-z0-9_ -]{0,58}$/
const KEY_LINE = /^([A-Za-z0-9_][A-Za-z0-9_ -]{0,58}?)[ \t]*:/
const LIST_ITEM = /^[ \t]*-[ \t]+(.*)$/
const BOM = String.fromCharCode(0xfeff)
/** Control characters, line and paragraph separators, the BOM, zero-width and bidirectional controls. None may be written into a value. */
const UNSAFE_RANGES: ReadonlyArray<readonly [number, number]> = [
  [0x00, 0x1f], [0x7f, 0x7f], [0x2028, 0x2029], [0xfeff, 0xfeff], [0x200b, 0x200f], [0x202a, 0x202e], [0x2066, 0x2069]
]
function hasUnsafeChar(value: string): boolean {
  for (const ch of value) {
    const code = ch.codePointAt(0) as number
    if (UNSAFE_RANGES.some(([low, high]) => code >= low && code <= high)) return true
  }
  return false
}

/** Any text as a value `formatScalar` accepts: unsafe characters become spaces, runs of white space one space, capped. */
export function cleanFrontmatterValue(text: string, max = FRONTMATTER_MAX_VALUE): string {
  let out = ''
  for (const ch of text) {
    const code = ch.codePointAt(0) as number
    out += UNSAFE_RANGES.some(([low, high]) => code >= low && code <= high) ? ' ' : ch
  }
  return [...out.replace(/\s+/g, ' ').trim()].slice(0, max).join('').trim()
}

interface Line {
  start: number
  end: number
  next: number
}

function lineAt(text: string, from: number): Line {
  const nl = text.indexOf('\n', from)
  if (nl === -1) return { start: from, end: text.length, next: text.length }
  const end = nl > from && text[nl - 1] === '\r' ? nl - 1 : nl
  return { start: from, end, next: nl + 1 }
}

type Token = { value: string; length: number } | { error: string }

/** Reads one scalar at the start of `s`. `inFlow` ends a plain scalar at `,` or `]` (inside `[...]`). */
function readScalar(s: string, inFlow: boolean): Token {
  const first = s[0]
  if (first === '"') {
    let out = ''
    for (let i = 1; i < s.length; i++) {
      const c = s[i] as string
      if (c === '\\') {
        const n = s[i + 1]
        if (n !== '"' && n !== '\\') return { error: 'an escape other than \\" and \\\\ in a quoted value' }
        out += n
        i++
      } else if (c === '"') {
        return { value: out, length: i + 1 }
      } else {
        out += c
      }
    }
    return { error: 'a quoted value that does not end' }
  }
  if (first === "'") {
    let out = ''
    for (let i = 1; i < s.length; i++) {
      const c = s[i] as string
      if (c === "'") {
        if (s[i + 1] === "'") {
          out += "'"
          i++
        } else {
          return { value: out, length: i + 1 }
        }
      } else {
        out += c
      }
    }
    return { error: 'a quoted value that does not end' }
  }
  if (first === undefined || '{|>&*!%@`'.includes(first) || (!inFlow && first === '[')) return { error: `a value that starts with "${first ?? ''}"` }
  let end = s.length
  for (let i = 0; i < s.length; i++) {
    const c = s[i] as string
    if (inFlow && (c === ',' || c === ']')) {
      end = i
      break
    }
    if (c === '#' && i > 0 && (s[i - 1] === ' ' || s[i - 1] === '\t')) {
      end = i
      break
    }
  }
  const raw = s.slice(0, end)
  return { value: raw.trimEnd(), length: raw.trimEnd().length }
}

function onlyComment(rest: string): boolean {
  const t = rest.trim()
  return t === '' || (t.startsWith('#') && /^[ \t]/.test(rest))
}

function checkValue(value: string): string | undefined {
  if (value.length > FRONTMATTER_MAX_VALUE) return `a value over ${FRONTMATTER_MAX_VALUE} characters`
  return undefined
}

/** `[a, "b, c", d]` → items, and the length consumed up to and including the `]`. */
function readFlowList(s: string): { items: string[]; length: number } | { error: string } {
  const items: string[] = []
  let i = 1
  for (;;) {
    while (s[i] === ' ' || s[i] === '\t') i++
    if (s[i] === ']') return { items, length: i + 1 }
    if (i >= s.length) return { error: 'a list that does not end' }
    const token = readScalar(s.slice(i), true)
    if ('error' in token) return token
    const bad = checkValue(token.value)
    if (bad) return { error: bad }
    if (items.length >= FRONTMATTER_MAX_ITEMS) return { error: `a list of more than ${FRONTMATTER_MAX_ITEMS} items` }
    items.push(token.value)
    i += token.length
    while (s[i] === ' ' || s[i] === '\t') i++
    if (s[i] === ',') i++
    else if (s[i] !== ']') return { error: 'a list item that is not followed by "," or "]"' }
  }
}

/** Reads the header of `text`. `none` = the note has no header; `invalid` = it has one this reader refuses. */
export function parseFrontmatter(text: string): FrontmatterResult {
  const bom = text.startsWith(BOM)
  const src = bom ? text.slice(1) : text
  const invalid = (message: string): FrontmatterResult => ({ ok: false, reason: 'invalid', message })

  const open = lineAt(src, 0)
  if (src.slice(open.start, open.end).trimEnd() !== '---') return { ok: false, reason: 'none', message: 'The note has no header.' }
  const eol: '\n' | '\r\n' = src[open.end] === '\r' ? '\r\n' : '\n'

  const fields = new Map<string, FrontmatterValue>()
  const spans = new Map<string, Span>()
  let pendingList: string | undefined
  let cursor = open.next
  let lines = 1

  for (;;) {
    if (cursor >= src.length) return { ok: false, reason: 'none', message: 'The header is never closed.' }
    if (cursor > FRONTMATTER_MAX_BYTES || ++lines > FRONTMATTER_MAX_LINES) return invalid(`The header is over ${FRONTMATTER_MAX_LINES} lines or ${FRONTMATTER_MAX_BYTES} bytes.`)
    const line = lineAt(src, cursor)
    const raw = src.slice(line.start, line.end)
    cursor = line.next
    if (raw.length > MAX_LINE) return invalid('A header line is too long.')
    const trimmed = raw.trimEnd()
    if (trimmed === '---' || trimmed === '...') {
      return { ok: true, frontmatter: { fields, body: src.slice(line.next), bom, eol, spans } }
    }
    if (raw.trim() === '' || /^[ \t]*#/.test(raw)) continue

    const item = LIST_ITEM.exec(raw)
    if (item) {
      if (pendingList === undefined) return invalid('A list item that belongs to no key.')
      const token = readScalar((item[1] as string).trimStart(), false)
      if ('error' in token) return invalid(`Unsupported header: ${token.error}.`)
      if (!onlyComment((item[1] as string).trimStart().slice(token.length))) return invalid('Unsupported header: text after a list item.')
      const bad = checkValue(token.value)
      if (bad) return invalid(`Unsupported header: ${bad}.`)
      const current = fields.get(pendingList)
      const list = Array.isArray(current) ? current : []
      if (list.length >= FRONTMATTER_MAX_ITEMS) return invalid(`Unsupported header: a list of more than ${FRONTMATTER_MAX_ITEMS} items.`)
      list.push(token.value)
      fields.set(pendingList, list)
      spans.set(pendingList, { kind: 'list', start: 0, end: 0, needsSpace: false })
      continue
    }
    if (/^[ \t]/.test(raw)) return invalid('Unsupported header: an indented or nested line.')

    const keyMatch = KEY_LINE.exec(raw)
    if (!keyMatch) return invalid('Unsupported header: a line that is not "key: value".')
    const key = (keyMatch[1] as string).trimEnd()
    if (!KEY.test(key)) return invalid('Unsupported header: a key with unusual characters.')
    if (fields.has(key)) return invalid(`Unsupported header: the key "${key}" appears twice.`)
    const colon = keyMatch[0].length
    if (raw[colon] !== undefined && raw[colon] !== ' ' && raw[colon] !== '\t') return invalid('Unsupported header: a value without a space after ":".')
    let p = colon
    while (raw[p] === ' ' || raw[p] === '\t') p++
    const rest = raw.slice(p)

    pendingList = undefined
    if (rest === '' || /^#/.test(rest) && p > colon) {
      fields.set(key, '')
      spans.set(key, { kind: 'scalar', start: line.start + p, end: line.start + p, needsSpace: p === colon })
      pendingList = key
      continue
    }
    if (rest.startsWith('[')) {
      const list = readFlowList(rest)
      if ('error' in list) return invalid(`Unsupported header: ${list.error}.`)
      if (!onlyComment(rest.slice(list.length))) return invalid('Unsupported header: text after a list.')
      fields.set(key, list.items)
      spans.set(key, { kind: 'list', start: 0, end: 0, needsSpace: false })
      continue
    }
    const token = readScalar(rest, false)
    if ('error' in token) return invalid(`Unsupported header: ${token.error}.`)
    if (!onlyComment(rest.slice(token.length))) return invalid('Unsupported header: text after a value.')
    const bad = checkValue(token.value)
    if (bad) return invalid(`Unsupported header: ${bad}.`)
    fields.set(key, token.value)
    spans.set(key, { kind: 'scalar', start: line.start + p, end: line.start + p + token.length, needsSpace: false })
  }
}

/** The text of a note without its header; the whole text when it has none. */
export function noteBody(text: string): string {
  const parsed = parseFrontmatter(text)
  if (parsed.ok) return parsed.frontmatter.body
  return text.startsWith(BOM) ? text.slice(1) : text
}

const PLAIN = /^[A-Za-z0-9_][A-Za-z0-9_ ./-]*$/
const SPECIAL_WORD = /^(?:true|false|yes|no|on|off|null|y|n)$/i

/** How a value is written: plain when that is unambiguous, otherwise double-quoted. Refuses anything that could end the line. */
export function formatScalar(value: string): string {
  if (hasUnsafeChar(value)) throw new FrontmatterError('A header value cannot contain line breaks or control characters.')
  if (value.length > FRONTMATTER_MAX_VALUE) throw new FrontmatterError(`A header value is limited to ${FRONTMATTER_MAX_VALUE} characters.`)
  if (value !== '' && PLAIN.test(value) && !value.endsWith(' ') && !SPECIAL_WORD.test(value) && !/^[\d.]+$/.test(value) && !/(?: #)/.test(value)) return value
  return `"${value.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`
}

/**
 * Sets one scalar field and changes nothing else: the BOM, the line endings, the other lines and the body stay byte for byte.
 * The key must exist and hold a single value; the result is read again and must say what was asked for.
 */
export function replaceScalar(text: string, key: string, value: string): string {
  const parsed = parseFrontmatter(text)
  if (!parsed.ok) throw new FrontmatterError(parsed.message)
  const { frontmatter } = parsed
  const span = frontmatter.spans.get(key)
  if (!span) throw new FrontmatterError(`The note has no "${key}" field to change.`)
  if (span.kind !== 'scalar') throw new FrontmatterError(`The "${key}" field is a list, not a single value.`)
  const formatted = formatScalar(value)
  const src = frontmatter.bom ? text.slice(1) : text
  const next = (frontmatter.bom ? BOM : '') + src.slice(0, span.start) + (span.needsSpace ? ' ' : '') + formatted + src.slice(span.end)
  const check = parseFrontmatter(next)
  if (!check.ok || check.frontmatter.fields.get(key) !== value || check.frontmatter.body !== frontmatter.body) {
    throw new FrontmatterError(`Could not change "${key}" safely.`)
  }
  return next
}

/** A header for a note Forgeloop creates. Keys are checked, values quoted when needed, always `\n`. */
export function renderFrontmatter(fields: Record<string, FrontmatterValue>): string {
  const lines = ['---']
  for (const [key, value] of Object.entries(fields)) {
    if (!KEY.test(key)) throw new FrontmatterError(`"${key}" is not a usable header key.`)
    if (Array.isArray(value)) {
      if (value.length > FRONTMATTER_MAX_ITEMS) throw new FrontmatterError(`A list is limited to ${FRONTMATTER_MAX_ITEMS} items.`)
      lines.push(`${key}:`, ...value.map((item) => `  - ${formatScalar(item)}`))
    } else {
      lines.push(`${key}: ${formatScalar(value)}`)
    }
  }
  lines.push('---', '')
  return lines.join('\n')
}

/** A field as one trimmed string: the value, or the items joined by a comma. */
export function fieldText(value: FrontmatterValue | undefined): string {
  return value === undefined ? '' : Array.isArray(value) ? value.join(', ') : value
}
