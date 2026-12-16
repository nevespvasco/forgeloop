/**
 * Makes model output safe to write into an Obsidian vault (ADR-0109). Model output is hostile, and a vault is not a
 * passive folder: plugins run code found in notes (Dataview `dataviewjs` and inline `$=` queries, Templater `<% %>`
 * on file creation), links can open `obsidian://` actions, and an image is fetched from wherever it points.
 *
 * What it does, line by line and outside fenced code unless said otherwise:
 *  - a fence whose language is not on the allow-list becomes `text` (this is what disarms `dataviewjs`, `dataview`, `tasks`…);
 *  - `<%` becomes `< %` everywhere, inside fences too (Templater replaces it even there);
 *  - `<` becomes `&lt;` (no raw HTML, comments or autolinks);
 *  - `[[` and `![[` are escaped (no wikilinks or embeds), and so is `![` (no images, so nothing is fetched);
 *  - `%%` is escaped (an Obsidian comment hides text from the reader);
 *  - a link whose address is not `http:`, `https:` or `mailto:` is shown as text with the address in code;
 *  - an inline code span that starts with `=` or `$=` (an inline query) gets a full-width `＝`;
 *  - a first line of `---` is escaped so the text cannot pose as the note's header;
 *  - a fence still open at the end is closed.
 * Zod-free and pure, so the renderer can use it for the preview.
 */
import { trimChars } from './paths'

/** Fence languages kept as written. Anything else, including every plugin language, is written as `text`. */
export const OBSIDIAN_CODE_LANGUAGES: ReadonlySet<string> = new Set([
  'text', 'txt', 'plaintext', 'md', 'markdown', 'json', 'jsonc', 'yaml', 'yml', 'toml', 'ini', 'xml', 'html', 'css', 'scss', 'diff', 'patch', 'sql', 'graphql',
  'bash', 'sh', 'shell', 'zsh', 'powershell', 'ps1', 'bat', 'dockerfile', 'makefile',
  'ts', 'typescript', 'tsx', 'js', 'javascript', 'jsx', 'mjs', 'cjs',
  'py', 'python', 'rb', 'ruby', 'go', 'rs', 'rust', 'java', 'kt', 'kotlin', 'swift', 'php', 'cs', 'csharp', 'c', 'h', 'cpp', 'hpp', 'lua', 'r', 'scala', 'dart'
])

const FENCE = /^( {0,3})(`{3,}|~{3,})(.*)$/
const SAFE_SCHEME = /^(?:https?:|mailto:)/i
const HAS_SCHEME = /^[a-z][a-z0-9+.-]*:/i

function fenceInfo(info: string): string {
  const lang = info.trim().split(/\s+/)[0]?.toLowerCase().replace(/^\{?\.?/, '').replace(/\}$/, '') ?? ''
  return OBSIDIAN_CODE_LANGUAGES.has(lang) ? lang : 'text'
}

const defuseTemplater = (s: string): string => s.replace(/<%/g, '< %')

/** Outside code: everything above except the fence rules. */
function inertText(s: string): string {
  let out = defuseTemplater(s)
  // Every quantifier is bounded so a line of "[[[[[…" or "](](](…" cannot make this quadratic.
  // One group for everything after "](": two bounded groups side by side would backtrack against each other.
  out = out.replace(/\[([^\]\n]{0,300})\]\(([^)]{0,1000})\)/g, (whole: string, label: string, target: string) => {
    const url = /^\s*<?([^\s>]*)/.exec(target)?.[1] ?? ''
    if (SAFE_SCHEME.test(url) || !HAS_SCHEME.test(url)) return whole
    return `${label} (\`${url.replace(/`/g, "'")}\`)`
  })
  // What the pass above could not read (a long label or title) must still not stay a live link to anything but a plain address:
  // an address with a scheme other than http(s)/mailto, an entity (`&#106;avascript:`) or an escape is broken so it is not a link.
  out = out.replace(/\]\(\s{0,10}<?([^)\s>]{0,300})/g, (whole: string, dest: string) =>
    SAFE_SCHEME.test(dest) || !/[:&\\]/.test(dest) ? whole : `]\\(${whole.slice(2)}`
  )
  out = out.replace(/\[\[/g, '\\[\\[')
  out = out.replace(/!\[/g, '!\\[')
  out = out.replace(/%%/g, '\\%\\%')
  out = out.replace(/</g, '&lt;')
  return out
}

/** Inside an inline code span only what a plugin would act on is changed. */
function inertSpan(body: string): string {
  return defuseTemplater(body).replace(/^(\s*)(\$?)=/, (_m, space: string, dollar: string) => `${space}${dollar}＝`)
}

/**
 * Text and inline code spans, in one linear pass: a span opens at a run of backticks and closes at the next run of the
 * same length (CommonMark), found by looking each run's successor up from the end instead of rescanning.
 */
function inertLine(line: string): string {
  if (!line.includes('`')) return inertText(line)
  const runs: Array<{ start: number; end: number }> = []
  for (const match of line.matchAll(/`+/g)) runs.push({ start: match.index, end: match.index + match[0].length })
  const next: number[] = new Array<number>(runs.length).fill(-1)
  const latest = new Map<number, number>()
  for (let i = runs.length - 1; i >= 0; i--) {
    const run = runs[i] as { start: number; end: number }
    const length = run.end - run.start
    next[i] = latest.get(length) ?? -1
    latest.set(length, i)
  }
  let out = ''
  let last = 0
  let i = 0
  while (i < runs.length) {
    const j = next[i] as number
    if (j === -1) {
      i++
      continue
    }
    const open = runs[i] as { start: number; end: number }
    const close = runs[j] as { start: number; end: number }
    out += inertText(line.slice(last, open.start)) + line.slice(open.start, open.end)
    out += inertSpan(line.slice(open.end, close.start)) + line.slice(close.start, close.end)
    last = close.end
    i = j + 1
  }
  return out + inertText(line.slice(last))
}

/** Code points that are never kept in a note's file name: controls, line separators, zero-width and bidirectional controls, the BOM. */
const NAME_BLOCKED: ReadonlyArray<readonly [number, number]> = [
  [0x00, 0x1f], [0x7f, 0x7f], [0x2028, 0x2029], [0xfeff, 0xfeff], [0x200b, 0x200f], [0x202a, 0x202e], [0x2066, 0x2069]
]

/**
 * A file name (without `.md`) made from any text, for a note Forgeloop creates: no path separators, no characters Obsidian
 * or common file systems dislike (`/ \ : * ? " < > | # ^ [ ]`), no controls, no leading or trailing dots or spaces, at most `max`
 * characters. Never empty, and never hidden (a leading dot would hide the note).
 */
export function safeNoteName(raw: string, max = 120): string {
  let out = ''
  for (const ch of raw.normalize('NFC')) {
    const code = ch.codePointAt(0) as number
    out += NAME_BLOCKED.some(([low, high]) => code >= low && code <= high) || '/\\:*?"<>|#^[]'.includes(ch) ? ' ' : ch
  }
  out = trimChars(out.replace(/\s+/g, ' ').trim().replace(/\.md$/i, ''), '. ')
  out = trimChars([...out].slice(0, max).join(''), '. ', 'end')
  return out === '' ? 'Untitled' : out
}

export function inertForObsidian(markdown: string): string {
  const lines = markdown.replace(/\r\n?/g, '\n').split('\n')
  const out: string[] = []
  let fence: { char: string; length: number } | undefined
  let seenContent = false

  for (const line of lines) {
    if (fence) {
      const close = FENCE.exec(line)
      if (close && (close[2] as string)[0] === fence.char && (close[2] as string).length >= fence.length && (close[3] as string).trim() === '') {
        out.push(`${close[1]}${close[2]}`)
        fence = undefined
      } else {
        out.push(defuseTemplater(line))
      }
      continue
    }
    const open = FENCE.exec(line)
    if (open && !((open[2] as string)[0] === '`' && (open[3] as string).includes('`'))) {
      fence = { char: (open[2] as string)[0] as string, length: (open[2] as string).length }
      out.push(`${open[1]}${open[2]}${fenceInfo(open[3] as string)}`)
      seenContent = true
      continue
    }
    if (!seenContent && line.trim() !== '') {
      seenContent = true
      if (line.trimEnd() === '---' || line.trimEnd() === '...') {
        out.push('\\' + line.trimEnd())
        continue
      }
    }
    out.push(inertLine(line))
  }
  if (fence) out.push(fence.char.repeat(fence.length))
  return out.join('\n')
}
