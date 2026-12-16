import { isSafeRelativePath, trimChars, trimTrailingSlashes } from './paths'

/**
 * Zod-free helpers for the Obsidian vault settings (ADR-0109), shared by core (which enforces them) and the renderer
 * (which explains a problem before the user saves). The schemas themselves are in `domain.ts`.
 */

export const OBSIDIAN_MAX_VAULTS = 20
export const OBSIDIAN_ID_PATTERN = /^[\w-]{1,60}$/
export const OBSIDIAN_PATH_LIMIT = 400

export function hasControlChar(text: string): boolean {
  for (const ch of text) {
    const code = ch.codePointAt(0) as number
    if (code < 32 || code === 127) return true
  }
  return false
}

/** A folder as typed: trimmed, without a trailing slash. `''` is the vault itself. */
export function normalizeObsidianFolder(folder: string): string {
  return trimTrailingSlashes(folder.trim())
}

/** Why `folder` cannot be used inside a vault, or undefined. A folder is plain, relative and never hidden (`.obsidian`, `.trash`, `.git`). */
export function obsidianFolderProblem(folder: string): string | undefined {
  const clean = normalizeObsidianFolder(folder)
  if (clean === '') return undefined
  if (clean.length > OBSIDIAN_PATH_LIMIT) return 'The folder path is too long.'
  if (hasControlChar(clean) || !isSafeRelativePath(clean)) return 'Use a folder inside the vault, like Tasks/Inbox.'
  if (clean.split('/').some((segment) => segment.startsWith('.'))) return 'Hidden folders (such as .obsidian) are never used.'
  return undefined
}

/** The fields of a vault entry these helpers read; `domain.ts` has the schema. */
export interface VaultEntry {
  id: string
  name: string
  path: string
  publishFolder?: string | undefined
  inboxFolder?: string | undefined
  readyValues?: string[] | undefined
}

/** A full path on this computer: starts with `/` (Linux, macOS) or a drive letter. */
export const isAbsoluteVaultPath = (path: string): boolean => path.startsWith('/') || /^[A-Za-z]:[\\/]/.test(path)

const trimPath = (path: string): string => (path.length > 1 ? trimChars(path, '\\/', 'end') || path.slice(0, 1) : path)

/**
 * Why a vault list cannot be saved, or undefined. Looks at the entries only, never at the disk: a vault whose folder went
 * missing must not block saving an unrelated setting (the status shows it instead).
 */
export function obsidianVaultsProblem(vaults: readonly VaultEntry[]): string | undefined {
  const ids = new Set<string>()
  const paths = new Set<string>()
  for (const vault of vaults) {
    if (ids.has(vault.id)) return `Two vaults use the id "${vault.id}".`
    ids.add(vault.id)
    if (!isAbsoluteVaultPath(vault.path)) return `The folder of "${vault.name}" must be a full path.`
    const path = trimPath(vault.path)
    if (paths.has(path)) return `The folder "${path}" is added twice.`
    paths.add(path)
    for (const [folder, label] of [[vault.publishFolder, 'The folder for new notes'], [vault.inboxFolder, 'The inbox folder']] as const) {
      const problem = folder === undefined ? undefined : obsidianFolderProblem(folder)
      if (problem) return `${label} of "${vault.name}": ${problem}`
    }
  }
  return undefined
}

/** The vault list as it is stored: names trimmed, paths without a trailing slash, folders clean, ready values trimmed and without repeats. */
export function cleanObsidianVaults(vaults: readonly VaultEntry[]): VaultEntry[] {
  return vaults.map((vault) => {
    const publishFolder = normalizeObsidianFolder(vault.publishFolder ?? '')
    const inboxFolder = normalizeObsidianFolder(vault.inboxFolder ?? '')
    const seen = new Set<string>()
    const readyValues = (vault.readyValues ?? []).map((value) => value.trim()).filter((value) => value !== '' && !seen.has(value.toLowerCase()) && !!seen.add(value.toLowerCase()))
    return {
      id: vault.id,
      name: vault.name.trim(),
      path: trimPath(vault.path),
      ...(publishFolder ? { publishFolder } : {}),
      ...(inboxFolder ? { inboxFolder } : {}),
      ...(readyValues.length > 0 ? { readyValues } : {})
    }
  })
}

/** A short id for a new vault, made from its name and different from the ids already used. */
export function newVaultId(name: string, taken: Iterable<string>): string {
  const used = new Set(taken)
  const base = trimChars(name.toLowerCase().replace(/[^a-z0-9]+/g, '-'), '-').slice(0, 40) || 'vault'
  if (!used.has(base)) return base
  for (let n = 2; n < 1000; n++) {
    const id = `${base}-${n}`
    if (!used.has(id)) return id
  }
  return `${base}-${Date.now().toString(36)}`
}
