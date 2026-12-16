import { lstat, open, readdir, realpath } from 'node:fs/promises'
import { basename, join, relative, sep } from 'node:path'
import { TreeScopeSchema, type ContextConfig, type ContextPreview, type TreeNode, type TreeScope, type TreeSearchMatch, type TreeSearchResult } from '@shared/domain'
import { effectiveIgnore } from '@shared/context-defaults'
import { compileIgnore, contextIgnore, globToRegExp, isSecretFile, type IgnoreMatcher } from '@shared/context-ignore'
import { compareCodeUnits } from '@shared/compare'
import { languageFromPath, trimTrailingSlashes } from '@shared/paths'
import { AppError } from '../errors'

const BINARY_EXT = new Set([
  'png', 'jpg', 'jpeg', 'gif', 'webp', 'ico', 'icns', 'pdf', 'zip', 'gz', 'tgz', 'tar', 'bz2', '7z',
  'woff', 'woff2', 'ttf', 'otf', 'eot', 'mp3', 'mp4', 'mov', 'wav', 'class', 'jar', 'so', 'dylib',
  'dll', 'exe', 'o', 'a', 'wasm', 'bin', 'sqlite', 'db', 'dmg', 'AppImage', 'deb'
])
const MAX_FILE_BYTES = 256 * 1024
const MAX_WALK_ENTRIES = 20_000

export { globToRegExp }

const hasGlob = (s: string) => /[*?]/.test(s)

interface WalkedFile {
  rel: string
  size: number
}

/** Resolve the project root to a real path; fails clearly when it is not a directory. */
async function resolveRoot(projectPath: string): Promise<string> {
  try {
    const root = await realpath(projectPath)
    if (!(await lstat(root)).isDirectory()) throw new Error('not a directory')
    return root
  } catch {
    throw new AppError(`Project folder not found or not a directory: ${projectPath}`, 'not-found')
  }
}

async function walk(root: string, ignored: IgnoreMatcher): Promise<{ files: WalkedFile[]; dirs: string[]; capped: boolean }> {
  const files: WalkedFile[] = []
  const dirs: string[] = []
  let count = 0
  let capped = false
  const visit = async (abs: string, rel: string): Promise<void> => {
    const entries = await readdir(abs, { withFileTypes: true }).catch(() => [])
    entries.sort((a, b) => a.name.localeCompare(b.name))
    for (const entry of entries) {
      if (++count > MAX_WALK_ENTRIES) {
        capped = true
        return
      }
      const childRel = rel ? `${rel}/${entry.name}` : entry.name
      if (entry.isSymbolicLink()) continue // never follow links out of the project
      if (entry.isDirectory()) {
        if (ignored(childRel, entry.name, true)) continue
        dirs.push(childRel)
        await visit(join(abs, entry.name), childRel)
      } else if (entry.isFile()) {
        if (ignored(childRel, entry.name, false)) continue
        const ext = entry.name.split('.').pop() ?? ''
        if (BINARY_EXT.has(ext)) continue
        const stat = await lstat(join(abs, entry.name)).catch(() => null)
        if (stat) files.push({ rel: childRel, size: stat.size })
      }
    }
  }
  await visit(root, '')
  return { files, dirs, capped }
}

function renderTree(name: string, files: WalkedFile[], dirs: string[], limit = 400): string {
  const paths = [...dirs.map((d) => `${d}/`), ...files.map((f) => f.rel)].sort(compareCodeUnits)
  const shown = paths.slice(0, limit)
  const lines = shown.map((p) => {
    const depth = p.replace(/\/$/, '').split('/').length - 1
    return `${'  '.repeat(depth)}${basename(p.replace(/\/$/, ''))}${p.endsWith('/') ? '/' : ''}`
  })
  if (paths.length > limit) lines.push(`… ${paths.length - limit} more entries`)
  return `${name}/\n${lines.map((l) => `  ${l}`).join('\n')}`
}

async function readTextFile(root: string, rel: string, maxBytes: number): Promise<string | null> {
  const abs = join(root, ...rel.split('/'))
  const real = await realpath(abs).catch(() => null)
  if (!real || (real !== root && !real.startsWith(root + sep))) return null // symlink escape
  const handle = await open(real, 'r').catch(() => null)
  if (!handle) return null
  try {
    const buffer = Buffer.alloc(Math.min(maxBytes, MAX_FILE_BYTES))
    const { bytesRead } = await handle.read(buffer, 0, buffer.length, 0)
    const slice = buffer.subarray(0, bytesRead)
    if (slice.subarray(0, 4096).includes(0)) return null // binary
    return slice.toString('utf8')
  } finally {
    await handle.close()
  }
}

function fenceFor(content: string): string {
  const longest = Math.max(0, ...(content.match(/`+/g) ?? []).map((m) => m.length))
  return '`'.repeat(Math.max(3, longest + 1))
}

/**
 * Build the `{{files}}` block: a directory tree overview followed by selected files, capped at
 * `maxBytes`. Used by the engine and by the UI context inspector so both see the same thing.
 */
export async function buildProjectContext(
  projectPath: string,
  config: ContextConfig,
  /** The app-wide ignore list from Settings; the built-in one when undefined. */
  appIgnore?: readonly string[]
): Promise<ContextPreview> {
  const root = await resolveRoot(projectPath)
  const { files, dirs } = await walk(root, contextIgnore(config, appIgnore))

  const selected: WalkedFile[] = []
  const seen = new Set<string>()
  const add = (file: WalkedFile) => {
    if (!seen.has(file.rel)) {
      seen.add(file.rel)
      selected.push(file)
    }
  }
  for (const raw of config.include) {
    const pattern = trimTrailingSlashes(raw.trim().replace(/^\.\//, ''))
    if (!pattern) continue
    if (hasGlob(pattern)) {
      const re = globToRegExp(pattern)
      files.filter((f) => re.test(f.rel)).forEach(add)
    } else {
      files.filter((f) => f.rel === pattern || f.rel.startsWith(`${pattern}/`)).forEach(add)
    }
  }

  const parts: string[] = []
  let bytes = 0
  const push = (text: string) => {
    parts.push(text)
    bytes += Buffer.byteLength(text)
  }
  if (config.includeTree) push(`Project tree (${basename(root)}):\n${renderTree(basename(root), files, dirs)}\n`)

  const included: string[] = []
  let truncated = false
  for (const file of selected) {
    const remaining = config.maxBytes - bytes
    if (remaining < 200) {
      truncated = true
      break
    }
    const content = await readTextFile(root, file.rel, remaining)
    if (content === null) continue
    const clipped = Buffer.byteLength(content) > remaining - 120
    const body = clipped ? content.slice(0, Math.max(0, remaining - 160)) + '\n… [truncated]' : content
    const fence = fenceFor(body)
    push(`\n### File: ${file.rel}\n${fence}${languageFromPath(file.rel)}\n${body.replace(/\n$/, '')}\n${fence}\n`)
    included.push(file.rel)
    if (clipped) {
      truncated = true
      break
    }
  }
  if (selected.length > included.length) truncated = true
  const sensitive = included.filter((rel) => isSecretFile(rel, basename(rel), false))
  return { text: parts.join(''), bytes, files: included, truncated, ...(sensitive.length ? { sensitive } : {}) }
}

/** The scope arrives from the renderer unparsed (IPC does not validate), so it is checked here before it reaches a RegExp. */
function parseScope(scope: unknown): TreeScope {
  const parsed = TreeScopeSchema.safeParse(scope ?? {})
  if (!parsed.success) throw new AppError('Invalid request.', 'invalid')
  return parsed.data
}

/**
 * Directory listing for the UI file picker, depth-limited. Entries the context would skip are listed too, marked with
 * the pattern that ignores them, so the user can see them and stop ignoring one; ignored folders are not opened.
 */
export async function listTree(projectPath: string, depth = 3, rawScope: unknown = {}, appIgnore?: readonly string[]): Promise<TreeNode> {
  const root = await resolveRoot(projectPath)
  const scope = parseScope(rawScope)
  const ignored = contextIgnore({ exclude: scope.exclude ?? [], disabledDefaults: scope.disabledDefaults }, appIgnore)
  const build = async (abs: string, level: number): Promise<TreeNode[]> => {
    const entries = await readdir(abs, { withFileTypes: true }).catch(() => [])
    entries.sort((a, b) => Number(b.isDirectory()) - Number(a.isDirectory()) || a.name.localeCompare(b.name))
    const nodes: TreeNode[] = []
    for (const entry of entries.slice(0, 500)) {
      if (entry.isSymbolicLink()) continue
      const path = relative(root, join(abs, entry.name)).split(sep).join('/')
      if (entry.isDirectory()) {
        const ignoredBy = ignored(path, entry.name, true)
        nodes.push({
          name: entry.name,
          path,
          type: 'dir',
          children: ignoredBy || level >= depth ? [] : await build(join(abs, entry.name), level + 1),
          ...(ignoredBy ? { ignoredBy } : {})
        })
      } else if (entry.isFile()) {
        const stat = await lstat(join(abs, entry.name)).catch(() => null)
        const ignoredBy = ignored(path, entry.name, false)
        nodes.push({ name: entry.name, path, type: 'file', size: stat?.size, ...(ignoredBy ? { ignoredBy } : {}) })
      }
    }
    return nodes
  }
  return { name: basename(root), path: '', type: 'dir', children: await build(root, 1) }
}

export const SEARCH_LIMIT = 200
const MAX_QUERY_CHARS = 200

/**
 * Finds files and folders by name or path across the whole project, under the same ignore rules as the context.
 * Plain text is a case-insensitive substring of the path; a query with `*` or `?` is a glob (matched against the path
 * or the bare name, so `*.ts` finds `src/a.ts`), which also previews what an include pattern would pick up.
 */
export async function searchProjectFiles(projectPath: string, query: unknown, rawScope: unknown = {}, appIgnore?: readonly string[], limit = SEARCH_LIMIT): Promise<TreeSearchResult> {
  if (typeof query !== 'string' || query.length > MAX_QUERY_CHARS) throw new AppError('Invalid search.', 'invalid')
  const root = await resolveRoot(projectPath)
  const scope = parseScope(rawScope)
  const text = query.trim()
  if (!text) return { matches: [], truncated: false }
  const { files, dirs, capped } = await walk(root, contextIgnore({ exclude: scope.exclude ?? [], disabledDefaults: scope.disabledDefaults }, appIgnore))

  let test: (path: string) => boolean
  if (hasGlob(text)) {
    const re = globToRegExp(text.replace(/^\.\//, ''))
    test = (path) => re.test(path) || re.test(path.slice(path.lastIndexOf('/') + 1))
  } else {
    const needle = text.toLowerCase()
    test = (path) => path.toLowerCase().includes(needle)
  }
  const lowered = text.toLowerCase()
  const nameHit = (path: string): number => (path.slice(path.lastIndexOf('/') + 1).toLowerCase().includes(lowered) ? 0 : 1)
  const matches: TreeSearchMatch[] = [
    ...dirs.filter(test).map((path): TreeSearchMatch => ({ path, type: 'dir' })),
    ...files.filter((f) => test(f.rel)).map((f): TreeSearchMatch => ({ path: f.rel, type: 'file', size: f.size }))
  ].sort((a, b) => nameHit(a.path) - nameHit(b.path) || a.path.localeCompare(b.path))
  return { matches: matches.slice(0, limit), truncated: matches.length > limit || capped }
}
