/**
 * Conversion between Markdown-ish text and Notion blocks. Pure, so it is easy to test.
 *
 * Writing: headings, paragraphs, bulleted / numbered / to-do lists, quotes, dividers and fenced code. Inline
 * formatting (bold, links) is kept as literal text on purpose: model output is untrusted and Notion annotations
 * add nothing that is worth the risk of mangling it.
 * Reading: the same set plus callouts, toggles, tables and links, flattened to Markdown.
 */

export const NOTION_TEXT_LIMIT = 2000
export const NOTION_MAX_BLOCKS = 500

export interface NotionBlockInput {
  object: 'block'
  type: string
  [key: string]: unknown
}

type RichText = { type: 'text'; text: { content: string } }

/** Rich text is limited to 2000 characters per element, so long text becomes several elements. */
export function richText(text: string): RichText[] {
  if (text === '') return []
  const parts: RichText[] = []
  for (let i = 0; i < text.length; i += NOTION_TEXT_LIMIT) parts.push({ type: 'text', text: { content: text.slice(i, i + NOTION_TEXT_LIMIT) } })
  return parts
}

const CODE_LANGUAGES = new Set([
  'abap', 'arduino', 'bash', 'basic', 'c', 'clojure', 'coffeescript', 'c++', 'c#', 'css', 'dart', 'diff', 'docker', 'elixir', 'elm', 'erlang',
  'flow', 'fortran', 'f#', 'gherkin', 'glsl', 'go', 'graphql', 'groovy', 'haskell', 'html', 'java', 'javascript', 'json', 'julia', 'kotlin',
  'latex', 'less', 'lisp', 'livescript', 'lua', 'makefile', 'markdown', 'markup', 'matlab', 'mermaid', 'nix', 'objective-c', 'ocaml', 'pascal',
  'perl', 'php', 'plain text', 'powershell', 'prolog', 'protobuf', 'python', 'r', 'reason', 'ruby', 'rust', 'sass', 'scala', 'scheme', 'scss',
  'shell', 'sql', 'swift', 'typescript', 'vb.net', 'verilog', 'vhdl', 'visual basic', 'webassembly', 'xml', 'yaml'
])

const LANGUAGE_ALIASES: Record<string, string> = {
  ts: 'typescript', tsx: 'typescript', js: 'javascript', jsx: 'javascript', mjs: 'javascript', cjs: 'javascript', py: 'python',
  sh: 'shell', zsh: 'shell', yml: 'yaml', md: 'markdown', cpp: 'c++', cs: 'c#', csharp: 'c#', rs: 'rust', golang: 'go', kt: 'kotlin',
  rb: 'ruby', dockerfile: 'docker', text: 'plain text', txt: 'plain text', objc: 'objective-c', ps1: 'powershell', tf: 'plain text'
}

export function notionLanguage(info: string): string {
  const word = (info.trim().split(/\s+/)[0] ?? '').toLowerCase()
  const mapped = LANGUAGE_ALIASES[word] ?? word
  return CODE_LANGUAGES.has(mapped) ? mapped : 'plain text'
}

const block = (type: string, content: Record<string, unknown>): NotionBlockInput => ({ object: 'block', type, [type]: content })

export function markdownToNotionBlocks(markdown: string, maxBlocks = NOTION_MAX_BLOCKS): { blocks: NotionBlockInput[]; truncated: boolean } {
  const blocks: NotionBlockInput[] = []
  const lines = markdown.replace(/\r\n?/g, '\n').split('\n')
  let paragraph: string[] = []
  let quote: string[] = []

  const flush = () => {
    if (paragraph.length > 0) blocks.push(block('paragraph', { rich_text: richText(paragraph.join('\n')) }))
    if (quote.length > 0) blocks.push(block('quote', { rich_text: richText(quote.join('\n')) }))
    paragraph = []
    quote = []
  }

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i] as string
    const fence = /^\s{0,3}```(.*)$/.exec(line)
    if (fence) {
      flush()
      const code: string[] = []
      i++
      while (i < lines.length && !/^\s{0,3}```\s*$/.test(lines[i] as string)) code.push(lines[i++] as string)
      blocks.push(block('code', { rich_text: richText(code.join('\n')), language: notionLanguage(fence[1] ?? '') }))
      continue
    }
    if (line.trim() === '') {
      flush()
      continue
    }
    const heading = /^(#{1,6})\s+(.*)$/.exec(line)
    if (heading) {
      flush()
      blocks.push(block(`heading_${Math.min((heading[1] as string).length, 3)}`, { rich_text: richText((heading[2] as string).trim()) }))
      continue
    }
    if (/^\s{0,3}([-*_])(\s*\1){2,}\s*$/.test(line)) {
      flush()
      blocks.push(block('divider', {}))
      continue
    }
    const todo = /^\s*[-*]\s+\[([ xX])\]\s+(.*)$/.exec(line)
    if (todo) {
      flush()
      blocks.push(block('to_do', { rich_text: richText(todo[2] as string), checked: todo[1] !== ' ' }))
      continue
    }
    const bullet = /^\s*[-*+]\s+(.*)$/.exec(line)
    if (bullet) {
      flush()
      blocks.push(block('bulleted_list_item', { rich_text: richText(bullet[1] as string) }))
      continue
    }
    const numbered = /^\s*\d{1,9}[.)]\s+(.*)$/.exec(line)
    if (numbered) {
      flush()
      blocks.push(block('numbered_list_item', { rich_text: richText(numbered[1] as string) }))
      continue
    }
    const quoted = /^\s{0,3}>\s?(.*)$/.exec(line)
    if (quoted) {
      if (paragraph.length > 0) flush()
      quote.push(quoted[1] as string)
      continue
    }
    if (quote.length > 0) flush()
    paragraph.push(line.trimEnd())
  }
  flush()

  return blocks.length > maxBlocks ? { blocks: blocks.slice(0, maxBlocks), truncated: true } : { blocks, truncated: false }
}

/* --------------------------------- reading -------------------------------- */

interface ReadBlock {
  type?: unknown
  has_children?: unknown
  children?: unknown
  [key: string]: unknown
}

const asArray = (value: unknown): unknown[] => (Array.isArray(value) ? value : [])

function plain(content: unknown): string {
  const rich = asArray((content as { rich_text?: unknown } | undefined)?.rich_text)
  return rich
    .map((t) => {
      const item = t as { plain_text?: unknown; text?: { content?: unknown } }
      return typeof item.plain_text === 'string' ? item.plain_text : typeof item.text?.content === 'string' ? item.text.content : ''
    })
    .join('')
}

/** Flatten blocks (with optional `children` attached by the client) to Markdown. Unknown block types are skipped. */
export function blocksToMarkdown(blocks: unknown[], depth = 0): string {
  const out: string[] = []
  const pad = '  '.repeat(depth)
  let counter = 0
  let previousType = ''

  for (const raw of blocks) {
    if (typeof raw !== 'object' || raw === null) continue // the server's payload is untrusted
    const b = raw as ReadBlock
    const type = typeof b.type === 'string' ? b.type : ''
    const content = b[type]
    const text = plain(content)
    counter = type === 'numbered_list_item' && previousType === type ? counter + 1 : type === 'numbered_list_item' ? 1 : 0
    previousType = type
    const children = asArray(b.children)

    switch (type) {
      case 'paragraph':
        out.push(`${pad}${text}`)
        break
      case 'heading_1':
      case 'heading_2':
      case 'heading_3':
        out.push(`${'#'.repeat(Number(type.slice(-1)))} ${text}`)
        break
      case 'bulleted_list_item':
        out.push(`${pad}- ${text}`)
        break
      case 'numbered_list_item':
        out.push(`${pad}${counter}. ${text}`)
        break
      case 'to_do':
        out.push(`${pad}- [${(content as { checked?: unknown } | undefined)?.checked ? 'x' : ' '}] ${text}`)
        break
      case 'quote':
      case 'callout':
        out.push(`${pad}> ${text.replace(/\n/g, `\n${pad}> `)}`)
        break
      case 'toggle':
        out.push(`${pad}- ${text}`)
        break
      case 'code': {
        const language = (content as { language?: unknown } | undefined)?.language
        out.push(`\`\`\`${typeof language === 'string' && language !== 'plain text' ? language : ''}`, plain(content), '```')
        break
      }
      case 'divider':
        out.push('---')
        break
      case 'child_page':
        out.push(`${pad}[Page: ${String((content as { title?: unknown } | undefined)?.title ?? '')}]`)
        break
      case 'bookmark':
      case 'link_preview':
        out.push(`${pad}${String((content as { url?: unknown } | undefined)?.url ?? '')}`)
        break
      case 'table_row':
        out.push(`${pad}| ${asArray((content as { cells?: unknown } | undefined)?.cells).map((cell) => plain({ rich_text: cell })).join(' | ')} |`)
        break
      default:
        break
    }
    if (children.length > 0 && type !== 'table') out.push(blocksToMarkdown(children, depth + 1))
    else if (children.length > 0) out.push(blocksToMarkdown(children, depth))
    if (['paragraph', 'code', 'quote', 'callout'].includes(type)) out.push('')
  }
  // Only trim blank lines: leading spaces on the first line are the indentation of nested children.
  return out.join('\n').replace(/\n{3,}/g, '\n\n').replace(/^\n+/, '').trimEnd()
}
