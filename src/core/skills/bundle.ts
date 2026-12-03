import { createHash } from 'node:crypto'
import { SKILL_NAME_PATTERN } from '@shared/skills'
import { listDir, readText } from './safe-fs'
import { parseFrontmatter } from './frontmatter'

/** Hard limits on what is read from one skill folder. */
export const SKILL_LIMITS = {
  skillMd: 128 * 1024,
  file: 96 * 1024,
  files: 40,
  depth: 3,
  totalBytes: 1024 * 1024
} as const

/** Text extensions that may be inlined as reference material. Everything else (scripts included) is never read. */
const REFERENCE_EXTENSIONS = new Set(['md', 'markdown', 'txt', 'json', 'yaml', 'yml'])

export const sha256 = (text: string): string => createHash('sha256').update(text, 'utf8').digest('hex')

export function isReferenceFile(path: string): boolean {
  const base = path.split('/').pop() ?? ''
  const dot = base.lastIndexOf('.')
  return dot > 0 && REFERENCE_EXTENSIONS.has(base.slice(dot + 1).toLowerCase())
}

export interface BundleFile {
  /** Relative to the skill folder, `/`-separated. */
  path: string
  text: string
  bytes: number
}

export interface NotLoaded {
  path: string
  reason: string
}

export interface SkillBundle {
  name: string
  description: string
  /** SKILL.md without frontmatter. */
  body: string
  /** `SKILL.md` first, then reference files sorted by path. */
  files: BundleFile[]
  notLoaded: NotLoaded[]
  /** Over every loaded file (path and content), so any change to what could be inlined changes it. */
  sha256: string
  bytes: number
}

export function hashFiles(files: readonly BundleFile[]): string {
  return sha256(
    [...files]
      .sort((a, b) => a.path.localeCompare(b.path))
      .map((f) => `${f.path}\0${sha256(f.text)}`)
      .join('\n')
  )
}

/** Build a bundle from already-read files (used for GitHub imports and by `loadBundle`). */
export function buildBundle(files: BundleFile[], notLoaded: NotLoaded[], fallbackName: string): SkillBundle | { error: string } {
  const main = files.find((f) => f.path === 'SKILL.md')
  if (!main) return { error: 'SKILL.md not found.' }
  const { data, body } = parseFrontmatter(main.text)
  const name = [data.name?.trim(), fallbackName].find((n) => n !== undefined && SKILL_NAME_PATTERN.test(n))
  if (!name) return { error: `The skill has no usable name (use letters, digits, ".", "_", "-"; max 64): "${(data.name ?? fallbackName).slice(0, 40)}".` }
  const ordered = [main, ...files.filter((f) => f !== main).sort((a, b) => a.path.localeCompare(b.path))]
  return {
    name,
    description: (data.description ?? '').replace(/\s+/g, ' ').trim().slice(0, 600),
    body,
    files: ordered,
    notLoaded,
    sha256: hashFiles(ordered),
    bytes: ordered.reduce((n, f) => n + f.bytes, 0)
  }
}

/** Read the skill folder `relDir` below `root`. Never follows links, never reads scripts or binaries. */
export async function loadBundle(root: string, relDir: string, fallbackName: string): Promise<SkillBundle | { error: string }> {
  const files: BundleFile[] = []
  const notLoaded: NotLoaded[] = []
  let total = 0

  const walk = async (rel: string, depth: number): Promise<void> => {
    const listing = await listDir(root, rel === '' ? relDir : `${relDir}/${rel}`)
    if (!listing) return
    for (const link of listing.links) notLoaded.push({ path: join(rel, link), reason: 'symbolic link (never followed)' })
    for (const entry of listing.entries) {
      const path = join(rel, entry.name)
      if (entry.kind === 'dir') {
        if (entry.name.startsWith('.') || entry.name === 'node_modules') notLoaded.push({ path: `${path}/`, reason: 'skipped folder' })
        else if (depth >= SKILL_LIMITS.depth) notLoaded.push({ path: `${path}/`, reason: 'too deep' })
        else await walk(path, depth + 1)
        continue
      }
      if (path !== 'SKILL.md' && !isReferenceFile(path)) {
        notLoaded.push({ path, reason: 'not a text reference file (never read or run)' })
        continue
      }
      if (files.length >= SKILL_LIMITS.files) {
        notLoaded.push({ path, reason: `more than ${SKILL_LIMITS.files} files` })
        continue
      }
      const cap = path === 'SKILL.md' ? SKILL_LIMITS.skillMd : SKILL_LIMITS.file
      const read = await readText(root, `${relDir}/${path}`, cap)
      if (read.text === undefined) {
        notLoaded.push({ path, reason: read.skipped ?? 'unreadable' })
        continue
      }
      const bytes = Buffer.byteLength(read.text, 'utf8')
      if (total + bytes > SKILL_LIMITS.totalBytes) {
        notLoaded.push({ path, reason: 'skill is larger than 1 MB in total' })
        continue
      }
      total += bytes
      files.push({ path, text: read.text, bytes })
    }
  }
  await walk('', 0)
  const built = buildBundle(files, notLoaded.sort((a, b) => a.path.localeCompare(b.path)), fallbackName)
  if ('error' in built && files.length === 0 && notLoaded.every((n) => n.path !== 'SKILL.md')) return { error: 'SKILL.md not found.' }
  return built
}

function join(rel: string, name: string): string {
  return rel === '' ? name : `${rel}/${name}`
}
