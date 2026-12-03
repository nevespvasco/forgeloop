/**
 * A small, safe Markdown parser. It produces a plain data tree (never HTML), so rendering it with
 * React cannot inject markup. Covers what model output commonly uses: headings, fenced code,
 * lists (nested), block quotes, tables, rules, emphasis, inline code and links.
 */

export type Inline =
  | { type: 'text'; text: string }
  | { type: 'code'; text: string }
  | { type: 'strong'; children: Inline[] }
  | { type: 'em'; children: Inline[] }
  | { type: 'link'; href: string; children: Inline[] }

export interface ListItem {
  inlines: Inline[]
  children: Block[]
}

export type Block =
  | { type: 'heading'; level: 1 | 2 | 3 | 4 | 5 | 6; inlines: Inline[] }
  | { type: 'paragraph'; inlines: Inline[] }
  | { type: 'code'; lang: string; file?: string; text: string; closed: boolean }
  | { type: 'list'; ordered: boolean; start: number; items: ListItem[] }
  | { type: 'quote'; blocks: Block[] }
  | { type: 'table'; header: Inline[][]; rows: Inline[][][] }
  | { type: 'hr' }

const FENCE = /^ {0,3}(`{3,}|~{3,})\s*(.*)$/
const HEADING = /^ {0,3}(#{1,6})\s+(.*?)(?:\s+#+)?\s*$/
const HR = /^ {0,3}([-*_])(?:\s*\1){2,}\s*$/
const QUOTE = /^ {0,3}>\s?(.*)$/
const LIST_ITEM = /^(\s*)([-*+]|\d{1,9}[.)])\s+(.*)$/
const TABLE_SEPARATOR = /^\s*\|?\s*:?-+:?\s*(?:\|\s*:?-+:?\s*)*\|?\s*$/

function indentOf(line: string): number {
  const match = /^\s*/.exec(line)
  return (match?.[0] ?? '').replace(/\t/g, '    ').length
}

function parseFenceInfo(info: string): { lang: string; file?: string } {
  const fileMatch = /\bfile=("[^"]+"|'[^']+'|\S+)/.exec(info)
  const file = fileMatch?.[1]?.replace(/^["']|["']$/g, '')
  const first = info.trim().split(/\s+/)[0] ?? ''
  const lang = first.startsWith('file=') ? '' : first
  return file ? { lang, file } : { lang }
}

function splitRow(line: string): string[] {
  const trimmed = line.trim().replace(/^\|/, '').replace(/\|$/, '')
  const cells: string[] = []
  let cell = ''
  for (let i = 0; i < trimmed.length; i++) {
    const ch = trimmed[i]
    if (ch === '\\' && trimmed[i + 1] === '|') {
      cell += '|'
      i++
    } else if (ch === '|') {
      cells.push(cell.trim())
      cell = ''
    } else cell += ch
  }
  cells.push(cell.trim())
  return cells
}

function startsBlock(line: string): boolean {
  return FENCE.test(line) || HEADING.test(line) || HR.test(line) || QUOTE.test(line) || LIST_ITEM.test(line)
}

export function parseMarkdown(source: string): Block[] {
  return parseBlocks(source.replace(/\r\n?/g, '\n').split('\n'))
}

const PARTIAL_LIST_MARKER = /^(?:[-*+]|\d{1,9}[.)]?)$/
const FENCE_CLOSE = /^ {0,3}(`{3,}|~{3,})\s*$/

/**
 * Index of the last line at which the document can be cut so that the lines before it never change again as more
 * text arrives, or -1. A cut sits after a blank line, outside a fenced block, before a line that starts flush left
 * and is not a list item: nothing a list, quote, table or paragraph does can reach across such a line, so
 * `parse(a + b)` equals `parse(a) + parse(b)` there. Anything less certain is simply not a boundary.
 */
function lastSafeBoundary(lines: readonly string[]): number {
  let fence: string | undefined
  let boundary = -1
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i] ?? ''
    if (fence !== undefined) {
      const closing = FENCE_CLOSE.exec(line)
      if (closing && (closing[1] ?? '')[0] === fence[0] && (closing[1] ?? '').length >= fence.length) fence = undefined
      continue
    }
    // The last line may still be growing: a lone `-` or `12` is a paragraph now but a list item one character later.
    const mayBecomeListItem = i === lines.length - 1 && PARTIAL_LIST_MARKER.test(line)
    if (i > 0 && line.trim() !== '' && (lines[i - 1] ?? '').trim() === '' && !/^\s/.test(line) && !LIST_ITEM.test(line) && !mayBecomeListItem) boundary = i
    fence = FENCE.exec(line)?.[1]
  }
  return boundary
}

/**
 * A parser for text that grows at the end (streamed model output). Blocks before the last safe boundary are
 * parsed once and reused as the same objects, so each new chunk only re-parses the open tail instead of the whole
 * document. Any input that does not extend the previous one starts over, so the result always equals
 * `parseMarkdown(source)`.
 */
export function createIncrementalParser(): (source: string) => Block[] {
  let stableText = ''
  let stableBlocks: Block[] = []
  return (source) => {
    const text = source.replace(/\r\n?/g, '\n')
    if (!text.startsWith(stableText)) {
      stableText = ''
      stableBlocks = []
    }
    const lines = text.slice(stableText.length).split('\n')
    const cut = lastSafeBoundary(lines)
    if (cut > 0) {
      const head = lines.slice(0, cut)
      stableBlocks = [...stableBlocks, ...parseBlocks(head)]
      stableText += head.join('\n') + '\n'
      return [...stableBlocks, ...parseBlocks(lines.slice(cut))]
    }
    return [...stableBlocks, ...parseBlocks(lines)]
  }
}

function parseBlocks(lines: string[]): Block[] {
  const blocks: Block[] = []
  let i = 0
  while (i < lines.length) {
    const line = lines[i] ?? ''
    if (line.trim() === '') {
      i++
      continue
    }

    const fence = FENCE.exec(line)
    if (fence) {
      const marker = fence[1] ?? '```'
      const info = parseFenceInfo(fence[2] ?? '')
      const body: string[] = []
      let closed = false
      i++
      while (i < lines.length) {
        const current = lines[i] ?? ''
        const closing = /^ {0,3}(`{3,}|~{3,})\s*$/.exec(current)
        if (closing && (closing[1] ?? '')[0] === marker[0] && (closing[1] ?? '').length >= marker.length) {
          closed = true
          i++
          break
        }
        body.push(current)
        i++
      }
      blocks.push({ type: 'code', ...info, text: body.join('\n'), closed })
      continue
    }

    const heading = HEADING.exec(line)
    if (heading) {
      blocks.push({
        type: 'heading',
        level: (heading[1] ?? '#').length as 1 | 2 | 3 | 4 | 5 | 6,
        inlines: parseInline(heading[2] ?? '')
      })
      i++
      continue
    }

    if (HR.test(line)) {
      blocks.push({ type: 'hr' })
      i++
      continue
    }

    if (QUOTE.test(line)) {
      const inner: string[] = []
      while (i < lines.length && QUOTE.test(lines[i] ?? '')) {
        inner.push(QUOTE.exec(lines[i] ?? '')?.[1] ?? '')
        i++
      }
      blocks.push({ type: 'quote', blocks: parseBlocks(inner) })
      continue
    }

    if (LIST_ITEM.test(line)) {
      const result = parseList(lines, i)
      blocks.push(result.block)
      i = result.next
      continue
    }

    if (line.includes('|') && TABLE_SEPARATOR.test(lines[i + 1] ?? '') && (lines[i + 1] ?? '').includes('|')) {
      const header = splitRow(line).map(parseInline)
      const rows: Inline[][][] = []
      i += 2
      while (i < lines.length && (lines[i] ?? '').trim() !== '' && (lines[i] ?? '').includes('|')) {
        rows.push(splitRow(lines[i] ?? '').map(parseInline))
        i++
      }
      blocks.push({ type: 'table', header, rows })
      continue
    }

    const paragraph: string[] = []
    while (i < lines.length && (lines[i] ?? '').trim() !== '' && (paragraph.length === 0 || !startsBlock(lines[i] ?? ''))) {
      paragraph.push((lines[i] ?? '').trim())
      i++
    }
    blocks.push({ type: 'paragraph', inlines: parseInline(paragraph.join('\n')) })
  }
  return blocks
}

function parseList(lines: string[], start: number): { block: Block; next: number } {
  const first = LIST_ITEM.exec(lines[start] ?? '')
  const baseIndent = indentOf(first?.[1] ?? '')
  const ordered = /\d/.test(first?.[2] ?? '')
  const startNumber = ordered ? Number.parseInt(first?.[2] ?? '1', 10) : 1
  const items: ListItem[] = []
  let i = start

  while (i < lines.length) {
    const match = LIST_ITEM.exec(lines[i] ?? '')
    if (!match || indentOf(match[1] ?? '') !== baseIndent || /\d/.test(match[2] ?? '') !== ordered) break
    const rest: string[] = []
    i++
    while (i < lines.length) {
      const current = lines[i] ?? ''
      if (current.trim() === '') {
        const upcoming = lines[i + 1] ?? ''
        if (upcoming.trim() !== '' && indentOf(upcoming) > baseIndent) {
          rest.push('')
          i++
          continue
        }
        break
      }
      if (indentOf(current) <= baseIndent) break
      rest.push(current)
      i++
    }
    const strip = Math.min(...rest.filter((l) => l.trim() !== '').map(indentOf), Number.POSITIVE_INFINITY)
    const dedented = rest.map((l) => (l.trim() === '' ? '' : l.replace(/\t/g, '    ').slice(Number.isFinite(strip) ? strip : 0)))
    items.push({ inlines: parseInline(match[3] ?? ''), children: parseBlocks(dedented) })
    // A single blank line between items keeps the list going.
    if ((lines[i] ?? '').trim() === '' && LIST_ITEM.test(lines[i + 1] ?? '') && indentOf(lines[i + 1] ?? '') === baseIndent) i++
  }
  return { block: { type: 'list', ordered, start: startNumber, items }, next: i }
}

const CODE_SPAN = /(`+)([^`]|[^`][\s\S]*?[^`])\1(?!`)/y
const STRONG_STAR = /\*\*(?=\S)([\s\S]*?\S)\*\*/y
const STRONG_UNDER = /__(?=\S)([\s\S]*?\S)__/y
const EM_STAR = /\*(?=\S)([^*]*?\S)\*/y
const EM_UNDER = /_(?=\S)([^_]*?\S)_/y
const LINK = /\[([^\]]+)\]\(\s*([^)\s]+)(?:\s+"[^"]*")?\s*\)/y

function matchAt(pattern: RegExp, source: string, index: number): RegExpExecArray | null {
  pattern.lastIndex = index
  return pattern.exec(source)
}

export function parseInline(source: string): Inline[] {
  const out: Inline[] = []
  let buffer = ''
  let i = 0
  const flush = (): void => {
    if (buffer) out.push({ type: 'text', text: buffer })
    buffer = ''
  }

  while (i < source.length) {
    const ch = source[i] ?? ''
    const prev = source[i - 1] ?? ' '

    if (ch === '\\' && /[\\`*_{}[\]()#+\-.!|>~]/.test(source[i + 1] ?? '')) {
      buffer += source[i + 1]
      i += 2
      continue
    }

    let match: RegExpExecArray | null = null
    if (ch === '`' && (match = matchAt(CODE_SPAN, source, i))) {
      flush()
      out.push({ type: 'code', text: (match[2] ?? '').trim() })
    } else if (ch === '*' && (match = matchAt(STRONG_STAR, source, i))) {
      flush()
      out.push({ type: 'strong', children: parseInline(match[1] ?? '') })
    } else if (ch === '_' && !/\w/.test(prev) && (match = matchAt(STRONG_UNDER, source, i))) {
      flush()
      out.push({ type: 'strong', children: parseInline(match[1] ?? '') })
    } else if (ch === '*' && (match = matchAt(EM_STAR, source, i))) {
      flush()
      out.push({ type: 'em', children: parseInline(match[1] ?? '') })
    } else if (ch === '_' && !/\w/.test(prev) && (match = matchAt(EM_UNDER, source, i)) && !/\w/.test(source[i + match[0].length] ?? ' ')) {
      flush()
      out.push({ type: 'em', children: parseInline(match[1] ?? '') })
    } else if (ch === '[' && (match = matchAt(LINK, source, i))) {
      flush()
      out.push({ type: 'link', href: match[2] ?? '', children: parseInline(match[1] ?? '') })
    } else {
      buffer += ch
      i++
      continue
    }
    i += match[0].length
  }
  flush()
  return out
}
