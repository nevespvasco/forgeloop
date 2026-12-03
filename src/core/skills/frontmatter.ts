/**
 * Minimal YAML-frontmatter reader for `SKILL.md`: flat `key: value` pairs, quoted strings and the `>` / `|`
 * block scalars. Anything fancier is ignored. Only `name` and `description` are ever used.
 */
export interface Frontmatter {
  data: Record<string, string>
  body: string
}

const KEY_LINE = /^([A-Za-z_][\w-]*):[ \t]*(.*)$/

function unquote(value: string): string {
  const v = value.trim()
  if (v.length >= 2 && v.startsWith('"') && v.endsWith('"')) return v.slice(1, -1).replace(/\\(["\\])/g, '$1').replace(/\\n/g, '\n')
  if (v.length >= 2 && v.startsWith("'") && v.endsWith("'")) return v.slice(1, -1).replace(/''/g, "'")
  return v
}

export function parseFrontmatter(text: string): Frontmatter {
  const source = text.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n')
  if (!source.startsWith('---\n')) return { data: {}, body: source }
  const end = source.indexOf('\n---', 3)
  if (end === -1) return { data: {}, body: source }
  const after = source.slice(end + 4)
  if (after !== '' && !after.startsWith('\n')) return { data: {}, body: source } // `----` is not a delimiter
  const lines = source.slice(4, end).split('\n')
  const data: Record<string, string> = {}

  for (let i = 0; i < lines.length; i++) {
    const match = KEY_LINE.exec(lines[i] ?? '')
    if (!match) continue
    const key = match[1] as string
    const rest = (match[2] ?? '').trim()
    const block = /^([>|])[+-]?$/.exec(rest)
    const continuation: string[] = []
    while (i + 1 < lines.length && /^[ \t]+\S|^[ \t]*$/.test(lines[i + 1] ?? '') && !KEY_LINE.test(lines[i + 1] ?? '')) {
      continuation.push((lines[++i] ?? '').trim())
    }
    if (block) {
      const parts = continuation.filter((l, index, all) => !(l === '' && (index === 0 || index === all.length - 1)))
      data[key] = block[1] === '>' ? parts.join(' ').replace(/\s+/g, ' ').trim() : parts.join('\n').trim()
    } else {
      const joined = [rest, ...continuation.filter((l) => l !== '')].join(' ')
      data[key] = unquote(joined)
    }
  }
  return { data, body: after.replace(/^\n/, '') }
}
