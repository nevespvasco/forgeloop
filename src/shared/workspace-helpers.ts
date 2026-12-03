/**
 * Zod-free helpers for the run workspace and the pull-request step (ADR-0033). The renderer previews the branch name
 * with the same function core uses, so what the user sees is what git gets (core still validates it with git itself).
 */

export const DEFAULT_BRANCH_PATTERN = 'forgeloop/{factory}-{run}'
export const MAX_BRANCH_CHARS = 120
/** GitHub caps a pull request title at 256 characters. */
export const PR_TITLE_LIMIT = 256

export interface BranchTokens {
  /** The factory's name. */
  factory: string
  /** The run id: only its random tail is used. */
  run: string
  /** What the run was started from, as a short label (`issue-12`, `pr-7`). Empty when it was started from nothing. */
  item?: string
  now?: Date
}

/** Lower-case letters, digits and single dashes; never starts or ends with a dash. */
export function slug(text: string, max = 40): string {
  return text
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '') // accents: é is e plus a combining mark, and the mark must not become a dash
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+/, '')
    .slice(0, max)
    .replace(/-+$/, '')
}

const two = (n: number) => String(n).padStart(2, '0')

/**
 * The branch name for a run. The pattern holds fixed tokens only (`{factory}`, `{item}`, `{date}`, `{run}`); it is
 * never rendered as a template, so nothing a model wrote can reach it. Anything else in the pattern that git would
 * refuse is replaced, and empty segments (a token that had no value) are dropped.
 */
export function branchNameFor(pattern: string | undefined, tokens: BranchTokens): string {
  const now = tokens.now ?? new Date()
  const date = `${now.getFullYear()}${two(now.getMonth() + 1)}${two(now.getDate())}`
  const text = (pattern?.trim() || DEFAULT_BRANCH_PATTERN).replace(/\{(factory|item|run|date)\}/g, (_, key: string) => {
    if (key === 'factory') return slug(tokens.factory) || 'factory'
    if (key === 'item') return slug(tokens.item ?? '')
    if (key === 'run') return slug(tokens.run).slice(-6)
    return date
  })
  const name = text
    .split('/')
    .map((segment) =>
      segment
        .replace(/[^A-Za-z0-9._-]+/g, '-')
        .replace(/-{2,}/g, '-')
        .replace(/\.{2,}/g, '.')
        .replace(/^[-.]+|[-.]+$/g, '')
        .replace(/\.lock$/i, '')
    )
    .filter(Boolean)
    .join('/')
    .slice(0, MAX_BRANCH_CHARS)
    .replace(/[-./]+$/, '')
  return name || `forgeloop/${slug(tokens.run).slice(-6) || 'run'}`
}

/** A short label for the item a run started from, for the `{item}` token. */
export function itemLabel(origin: { ref: { source: string; kind?: string; number?: number } } | undefined): string {
  const ref = origin?.ref
  if (ref?.source === 'github' && ref.number) return `${ref.kind === 'pr' ? 'pr' : 'issue'}-${ref.number}`
  return ''
}

/** Split a model's answer into a pull request title and description: the first line is the title, the rest the body. */
export function splitTitleAndBody(text: string): { title: string; body: string } {
  const lines = text.replace(/\r\n/g, '\n').trim().split('\n')
  const first = lines.shift() ?? ''
  const title = first
    .replace(/^\s*#{1,6}\s+/, '')
    .replace(/^\s*(?:pr\s+)?title\s*:\s*/i, '')
    .replace(/^["'`*_]+|["'`*_]+$/g, '')
    .trim()
  return { title, body: lines.join('\n').trim() }
}
