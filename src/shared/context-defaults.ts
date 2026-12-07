/**
 * The built-in ignore list of the factory context (`{{files}}`), and the helpers that combine it with the app-wide
 * list in Settings and a factory's own switches. Zod-free on purpose: the renderer shows and edits these lists.
 *
 * Syntax (same as the factory's `exclude`, ADR-0030): `*`, `**` and `?` globs, matched against the path relative to
 * the project or against the bare file name; a trailing `/` limits a pattern to directories; a leading `!` keeps what
 * a pattern in the same list would have ignored.
 */

/** Dependency, build and tool folders: large, generated and rarely what a prompt needs. */
const IGNORED_DIRS = [
  'node_modules/', '.git/', '.hg/', '.svn/', 'dist/', 'build/', 'out/', 'target/', '.next/', '.nuxt/',
  '.svelte-kit/', '.turbo/', '.cache/', '.venv/', 'venv/', '__pycache__/', '.pytest_cache/', '.mypy_cache/',
  'coverage/', '.idea/', '.gradle/', 'vendor/', 'Pods/', '.terraform/'
] as const

/** Lockfiles and OS litter: noisy, no signal for a model. */
const IGNORED_FILES = [
  'package-lock.json', 'pnpm-lock.yaml', 'yarn.lock', 'bun.lockb', 'Cargo.lock', 'poetry.lock',
  'composer.lock', 'Gemfile.lock', '.DS_Store'
] as const

/** Files that usually hold credentials. Anything that matches is sent to the model if included, so they are ignored by default. */
export const SECRET_IGNORE_PATTERNS = [
  '.env', '.env.*', '.npmrc', '.netrc', '*.pem', '*.key', '*.p12', '*.pfx', 'id_rsa*', 'id_ecdsa*', 'id_ed25519*'
] as const

/** Template files that look like secrets but are meant to be shared. */
export const SECRET_IGNORE_EXCEPTIONS = ['!.env.example', '!.env.sample', '!.env.template'] as const

export const BUILTIN_CONTEXT_IGNORE: readonly string[] = [
  ...IGNORED_DIRS,
  ...IGNORED_FILES,
  ...SECRET_IGNORE_PATTERNS,
  ...SECRET_IGNORE_EXCEPTIONS
]

/**
 * Generated or boilerplate files that are noise for a model but not covered by the built-in ignore list: minified and
 * source-map output, logs, test snapshots, build caches and licence texts. These are not hidden silently. They are the
 * starting point of a project's own Exclude list, which the user can edit, and can be added again with one button.
 */
export const STANDARD_EXCLUDE: readonly string[] = [
  '*.min.js', '*.min.css', '*.map', '*.log', '*.snap', '*.tsbuildinfo', '.eslintcache', 'LICENSE*'
]

/** The standard exclusions a list does not have yet, in order. */
export const missingStandardExcludes = (current: readonly string[]): string[] => STANDARD_EXCLUDE.filter((pattern) => !current.includes(pattern))

/** Patterns bound to the list sizes the schemas accept. */
export const MAX_IGNORE_PATTERNS = 200
export const MAX_IGNORE_PATTERN_CHARS = 200

const SECRET_SET: ReadonlySet<string> = new Set<string>(SECRET_IGNORE_PATTERNS)

/** Whether a pattern is one of the credential patterns (an exception such as `!.env.example` is not). */
export const isSecretPattern = (pattern: string): boolean => SECRET_SET.has(pattern)

/** The list a factory actually applies: the app-wide list (the built-in one until the user edits it) minus what the factory switched off. */
export function effectiveIgnore(appList: readonly string[] | undefined, disabled: readonly string[] = []): string[] {
  const off = new Set(disabled)
  return (appList ?? BUILTIN_CONTEXT_IGNORE).filter((pattern) => !off.has(pattern))
}

/** The credential patterns a list does not cover, so the UI can warn that such files may reach the model. */
export const missingSecretPatterns = (effective: readonly string[]): string[] =>
  SECRET_IGNORE_PATTERNS.filter((pattern) => !effective.includes(pattern))

/** Drops credential patterns from a factory's switched-off list. Used on anything that did not come from this user's own UI. */
export const stripSecretDefaults = (disabled: readonly string[]): string[] => disabled.filter((pattern) => !isSecretPattern(pattern))
