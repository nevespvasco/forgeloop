import { SECRET_IGNORE_EXCEPTIONS, SECRET_IGNORE_PATTERNS, effectiveIgnore } from './context-defaults'
import type { ContextConfig } from './domain'
import { trimTrailingSlashes } from './paths'

/**
 * Glob matching and ignore lists for the factory context. Zod-free and free of Node APIs: core uses it to walk the
 * project, and the renderer's mock API uses the very same code, so what `dev:ui` shows is what the app does.
 */

/** Convert a simple glob (`*`, `**`, `?`) to a RegExp that matches `/`-separated relative paths. */
export function globToRegExp(glob: string): RegExp {
  let pattern = ''
  for (let i = 0; i < glob.length; i++) {
    const c = glob[i] as string
    if (c === '*') {
      if (glob[i + 1] === '*') {
        i++
        if (glob[i + 1] === '/') {
          i++
          pattern += '(?:.*/)?'
        } else pattern += '.*'
      } else pattern += '[^/]*'
    } else if (c === '?') pattern += '[^/]'
    else pattern += c.replace(/[.+^${}()|[\]\\]/g, '\\$&')
  }
  return new RegExp(`^${pattern}$`)
}

/** What an ignore list says about one entry: the pattern that ignores it, or undefined when it is kept. */
export type IgnoreMatcher = (rel: string, name: string, isDir: boolean) => string | undefined

/**
 * Compiles an ignore list (see `shared/context-defaults.ts` for the syntax). An entry is ignored by the first
 * positive pattern that matches it unless a `!` pattern of the same list matches it too. A pattern matches the path
 * relative to the project or the bare name, and with a trailing `/` only directories.
 */
export function compileIgnore(patterns: readonly string[]): IgnoreMatcher {
  const compile = (raw: string) => {
    const dirOnly = raw.endsWith('/')
    return { raw, dirOnly, re: globToRegExp(trimTrailingSlashes(raw)) }
  }
  const positive = patterns.filter((p) => p.trim() && !p.startsWith('!')).map((p) => compile(p.trim()))
  const negated = patterns.filter((p) => p.startsWith('!') && p.slice(1).trim()).map((p) => compile(p.slice(1).trim()))
  const hits = (rule: { dirOnly: boolean; re: RegExp }, rel: string, name: string, isDir: boolean): boolean =>
    (!rule.dirOnly || isDir) && (rule.re.test(rel) || rule.re.test(name))
  return (rel, name, isDir) => {
    const rule = positive.find((r) => hits(r, rel, name, isDir))
    if (!rule) return undefined
    return negated.some((r) => hits(r, rel, name, isDir)) ? undefined : rule.raw
  }
}



/** Whether a file name looks like it holds credentials (the secret defaults, minus the shareable templates). */
export const isSecretFile = compileIgnore([...SECRET_IGNORE_PATTERNS, ...SECRET_IGNORE_EXCEPTIONS])

/** The matcher a factory's context applies: its own `exclude`, and the effective defaults (app-wide list minus what it switched off). */
export function contextIgnore(config: Pick<ContextConfig, 'exclude' | 'disabledDefaults'>, appIgnore: readonly string[] | undefined): IgnoreMatcher {
  const defaults = compileIgnore(effectiveIgnore(appIgnore, config.disabledDefaults))
  const own = compileIgnore(config.exclude)
  return (rel, name, isDir) => own(rel, name, isDir) ?? defaults(rel, name, isDir)
}
