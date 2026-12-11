/**
 * The languages the kit's code block highlights (ADR-0084), and the names a fenced block may use for them. Anything
 * else is not highlighted: the plain code block stays. Relative imports only (no `@/` alias in Vitest).
 */
export type HighlightLanguage = 'ts' | 'js' | 'json' | 'bash'

const ALIASES: Readonly<Record<string, HighlightLanguage>> = {
  ts: 'ts',
  tsx: 'ts',
  typescript: 'ts',
  js: 'js',
  jsx: 'js',
  mjs: 'js',
  cjs: 'js',
  javascript: 'js',
  json: 'json',
  jsonc: 'json',
  bash: 'bash',
  sh: 'bash',
  shell: 'bash',
  zsh: 'bash'
}

/** The highlight language for a fence's language tag, or `undefined` when the kit has none for it. */
export function highlightLanguage(lang: string | undefined): HighlightLanguage | undefined {
  return lang ? ALIASES[lang.trim().toLowerCase()] : undefined
}
