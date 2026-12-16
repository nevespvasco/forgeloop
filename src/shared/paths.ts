/** Pure path helpers shared by the engine, the artifact writer and the UI. */

/** `text` without the characters of `chars` at its start, its end or both. Loops, not `/^x+|x+$/`, which backtracks quadratically. */
export function trimChars(text: string, chars: string, side: 'start' | 'end' | 'both' = 'both'): string {
  let start = 0
  let end = text.length
  if (side !== 'end') while (start < end && chars.includes(text[start] as string)) start++
  if (side !== 'start') while (end > start && chars.includes(text[end - 1] as string)) end--
  return text.slice(start, end)
}

/** The text without the slashes it ends with. A loop, not `/\/+$/`, which backtracks quadratically on a long run of slashes. */
export function trimTrailingSlashes(text: string): string {
  let end = text.length
  while (end > 0 && text[end - 1] === '/') end--
  return text.slice(0, end)
}

/**
 * True when `file` is a plain relative path that stays inside its root: no absolute paths, drive
 * letters, `..` segments, NUL bytes or empty segments. Callers must still resolve symlinks.
 */
export function isSafeRelativePath(file: string): boolean {
  if (!file || file.includes('\0') || file.includes('\\')) return false
  if (file.startsWith('/') || file.startsWith('~') || /^[A-Za-z]:/.test(file)) return false
  const parts = file.split('/')
  return parts.every((part) => part !== '' && part !== '..' && part !== '.')
}

export function normalizeRelativePath(file: string): string {
  return file.trim().replace(/^\.\//, '').replace(/\\/g, '/')
}

export function languageFromPath(file: string): string {
  const ext = file.split('.').pop()?.toLowerCase() ?? ''
  const map: Record<string, string> = {
    ts: 'typescript', tsx: 'tsx', js: 'javascript', jsx: 'jsx', mjs: 'javascript', cjs: 'javascript',
    py: 'python', rs: 'rust', go: 'go', java: 'java', kt: 'kotlin', swift: 'swift', rb: 'ruby',
    php: 'php', cs: 'csharp', c: 'c', h: 'c', cpp: 'cpp', hpp: 'cpp', sh: 'bash', zsh: 'bash',
    json: 'json', yml: 'yaml', yaml: 'yaml', toml: 'toml', md: 'markdown', html: 'html',
    css: 'css', scss: 'scss', sql: 'sql', xml: 'xml'
  }
  return map[ext] ?? ext
}
