/**
 * The end-to-end specs a change adds or changes, as arguments for one of the project's listed test scripts (ADR-0156).
 *
 * The paths come from git and name files the model wrote, so they are hostile text. This module is pure and browser-safe: it keeps a
 * path only when it is a plain relative path that can never be read as an option, names a spec or test file, and sits under an
 * end-to-end folder. The engine checks the list again, and the host checks that each file exists inside the folder, before any of it
 * becomes an argument. Nothing here is ever shell text: the command is run as an argument vector.
 */
import { safeRelPath } from './base-checks'

/** The id of the verification step the edition adds to run them. */
export const CHANGED_SPECS_ID = 'changed-specs'

/** The most specs one verification round runs: enough for a feature's specs, not a way to run the whole suite one file at a time. */
export const MAX_CHANGED_SPECS = 40

/** A token of the step's own command: what a shell would read literally. The command is still never given to one. */
export const SAFE_ARG = /^[A-Za-z0-9_@%+=:,./-]+$/

/** `login.spec.ts`, `cart.test.tsx`, `flow.e2e.spec.mjs`: a spec or test file of a JavaScript or TypeScript runner, and not a snapshot of one. */
const SPEC_FILE = /\.(?:spec|test)\.(?:[cm]?[jt]s|[jt]sx)$/
/** A folder (or file name) word that says end-to-end: `e2e`, `e2e-mobile`, `playwright`, `cypress`, `acceptance`. */
const END_TO_END_WORDS: ReadonlySet<string> = new Set(['e2e', 'playwright', 'cypress', 'acceptance'])
/** Folders a spec of the project never lives in. */
const NOT_PROJECT_SEGMENTS: ReadonlySet<string> = new Set(['node_modules', 'dist', 'build', 'out', 'coverage'])

const words = (segment: string) => segment.toLowerCase().split(/[^a-z0-9]+/).filter(Boolean)

/**
 * The path as it may be handed to a runner, or undefined. Relative, no `..`, plain characters only (`safeRelPath`), and no segment
 * that starts with `-` or `.`: an argument that starts with `-` would be read as an option, a hidden folder is never the project's spec.
 */
export function safeSpecPath(path: string): string | undefined {
  const p = safeRelPath(path)
  if (!p) return undefined
  const segments = p.split('/')
  if (segments.some((s) => s.startsWith('-') || s.startsWith('.') || NOT_PROJECT_SEGMENTS.has(s))) return undefined
  return p
}

/** Whether a safe path is an end-to-end spec: a spec or test file whose folders or own name say end-to-end. A unit test is the `test` check's. */
export function isEndToEndSpec(path: string): boolean {
  const p = safeSpecPath(path)
  if (!p || !SPEC_FILE.test(p)) return false
  return p.split('/').some((segment) => words(segment).some((w) => END_TO_END_WORDS.has(w)))
}

/** The end-to-end specs among changed paths: checked, without repeats, sorted, at most `MAX_CHANGED_SPECS`. */
export function changedSpecArgs(paths: readonly unknown[]): string[] {
  const found = new Set<string>()
  for (const raw of paths.slice(0, 5_000)) {
    if (typeof raw !== 'string') continue
    const p = safeSpecPath(raw)
    if (p && isEndToEndSpec(p)) found.add(p)
  }
  return [...found].sort((a, b) => a.localeCompare(b)).slice(0, MAX_CHANGED_SPECS)
}

/** The step's own command as an argument vector, or undefined when any token is not plain: then nothing runs. */
export function commandTokens(command: string | undefined): string[] | undefined {
  const tokens = (command ?? '').trim().split(/\s+/).filter(Boolean)
  if (tokens.length === 0 || tokens.length > 20 || !tokens.every((t) => SAFE_ARG.test(t))) return undefined
  return tokens
}

/** Why the step did not run when the change has no end-to-end spec: fixed words. */
export const NO_CHANGED_SPECS = 'No end-to-end spec was added or changed, so none was run.'

/** What the reviewers and the fix step are told before the step's output: fixed words, so nobody can mistake who ran it. */
export const CHANGED_SPECS_HEADING = 'End-to-end specs this change adds or changes, run by Forgeloop itself, not by the author (empty when the change touches none):'
