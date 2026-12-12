import { createHash } from 'node:crypto'
import { isSafeRelativePath } from '@shared/paths'
import { AppError } from '../errors'
import { buildBundle, isReferenceFile, SKILL_LIMITS, type BundleFile, type NotLoaded, type SkillBundle } from './bundle'

/**
 * The slice of the integration's `ApiHttp` that skill import needs (`ApiHttp` satisfies it structurally).
 * It only ever talks to the one configured GitHub host, caps response sizes and scrubs the token from errors.
 * Skill import adds no network access of its own.
 */
export interface SkillHttp {
  json(request: { path: string; headers?: Record<string, string>; maxBytes?: number }): Promise<unknown>
  ok(request: { path: string; headers?: Record<string, string>; maxBytes?: number }): Promise<{ text: string; truncated: boolean }>
}

export interface GithubSkillUrl {
  owner: string
  repo: string
  /** Branch, tag or commit as written in the URL. */
  ref?: string
  /** Folder inside the repository (no leading or trailing slash); `''` = the repository root. */
  path: string
}

const SEGMENT = /^[A-Za-z0-9._-]+$/
const SHA = /^[0-9a-f]{40}$/i
export const MAX_IMPORT_FILES = 80
/** Most skill folders offered to pick from when a link holds several. */
export const MAX_IMPORT_CHOICES = 60

/** The location holds more than one skill. Nothing was downloaded; the caller offers the folders to pick from. */
export class SeveralSkillsError extends AppError {
  constructor(
    readonly commit: string,
    /** Skill folders inside the repository, sorted, at most `MAX_IMPORT_CHOICES`. */
    readonly folders: string[],
    readonly truncated: boolean
  ) {
    super(`That location holds several skills (${folders.slice(0, 6).join(', ')}${folders.length > 6 || truncated ? ', …' : ''}). Pick one.`, 'invalid')
    this.name = 'SeveralSkillsError'
  }
}

/** `https://github.com/<owner>/<repo>[/tree/<ref>[/<folder>]]`, or a `/blob/<ref>/<folder>/SKILL.md` link. */
export function parseGithubUrl(raw: string, webHosts: readonly string[] = ['github.com']): GithubSkillUrl {
  let url: URL
  try {
    url = new URL(raw.trim())
  } catch {
    throw new AppError('That is not a valid URL. Use a link such as https://github.com/owner/repo/tree/<commit>/<folder>.', 'invalid')
  }
  if (url.protocol !== 'https:') throw new AppError('Skill URLs must start with https://.', 'invalid')
  if (!webHosts.includes(url.host.toLowerCase())) throw new AppError(`Skills can only be imported from ${webHosts.join(', ')}.`, 'invalid')
  const parts = url.pathname.split('/').filter(Boolean)
  const [owner, repoRaw, kind, ref, ...rest] = parts
  const repo = repoRaw?.replace(/\.git$/, '')
  if (!owner || !repo || !SEGMENT.test(owner) || !SEGMENT.test(repo))
    throw new AppError('The URL must name a repository: https://github.com/owner/repo', 'invalid')
  if (kind !== undefined && kind !== 'tree' && kind !== 'blob') throw new AppError('Use a link to the repository or to a folder in it (…/tree/<ref>/<folder>).', 'invalid')
  const segments = kind ? rest : []
  if (kind === 'blob' && segments[segments.length - 1]?.toLowerCase() === 'skill.md') segments.pop()
  const path = segments.map((s) => decodeURIComponent(s)).join('/')
  if (path && !isSafeRelativePath(path)) throw new AppError('The folder in that URL is not a plain relative path.', 'invalid')
  return { owner, repo, ...(kind && ref ? { ref: decodeURIComponent(ref) } : {}), path }
}

interface TreeEntry {
  path: string
  type: 'blob' | 'tree' | string
  sha: string
  size?: number
}

export interface FetchedSkill {
  bundle: SkillBundle
  repo: string
  commit: string
  /** Folder inside the repository. */
  path: string
}

const encodePath = (path: string): string => path.split('/').map(encodeURIComponent).join('/')

/** The git object id of a text blob, to check that what the API sent is what the pinned commit contains. */
export function gitBlobSha(text: string): string {
  const bytes = Buffer.from(text, 'utf8')
  return createHash('sha1').update(`blob ${bytes.length}\0`).update(bytes).digest('hex') // NOSONAR: git names objects by SHA-1; this compares with git's id, it protects nothing
}

/**
 * Fetch a skill folder from GitHub at an exact commit. Only text reference files are downloaded; scripts and
 * anything else is listed as "not loaded" and never fetched. Each file is checked against the blob id in the commit's tree.
 */
export async function fetchGithubSkill(http: SkillHttp, target: GithubSkillUrl): Promise<FetchedSkill> {
  const { owner, repo } = target
  const slug = `${encodeURIComponent(owner)}/${encodeURIComponent(repo)}`

  let commit: string
  if (target.ref && SHA.test(target.ref)) commit = target.ref.toLowerCase()
  else {
    const info = (await http.json({ path: `/repos/${slug}/commits/${encodeURIComponent(target.ref ?? 'HEAD')}`, maxBytes: 512 * 1024 })) as { sha?: unknown }
    if (typeof info.sha !== 'string' || !SHA.test(info.sha)) throw new AppError('GitHub did not return a commit for that reference.', 'bad-request')
    commit = info.sha.toLowerCase()
  }

  const listing = (await http.json({ path: `/repos/${slug}/git/trees/${commit}?recursive=1`, maxBytes: 8 * 1024 * 1024 })) as {
    tree?: TreeEntry[]
    truncated?: boolean
  }
  if (listing.truncated) throw new AppError('That repository is too large to list. Link to a folder inside it instead.', 'invalid')
  const blobs = (listing.tree ?? []).filter((e) => e.type === 'blob' && typeof e.path === 'string')

  // Which folder holds the skill?
  const prefix = target.path ? `${target.path}/` : ''
  let dir = target.path
  if (!blobs.some((e) => e.path === `${prefix}SKILL.md`)) {
    const candidates = blobs.filter((e) => e.path.startsWith(prefix) && e.path.endsWith('/SKILL.md') && e.path.slice(prefix.length).split('/').length <= 4)
    if (candidates.length === 0) throw new AppError('No SKILL.md was found at that location.', 'not-found')
    if (candidates.length > 1) {
      const folders = candidates.map((c) => c.path.replace(/\/SKILL\.md$/, '')).sort((a, b) => a.localeCompare(b))
      throw new SeveralSkillsError(commit, folders.slice(0, MAX_IMPORT_CHOICES), folders.length > MAX_IMPORT_CHOICES)
    }
    dir = (candidates[0] as TreeEntry).path.replace(/\/SKILL\.md$/, '')
  }
  const dirPrefix = dir ? `${dir}/` : ''

  const files: BundleFile[] = []
  const notLoaded: NotLoaded[] = []
  let total = 0
  for (const entry of blobs.filter((e) => e.path.startsWith(dirPrefix))) {
    const rel = entry.path.slice(dirPrefix.length)
    const depth = rel.split('/').length - 1
    if (!isSafeRelativePath(rel) || rel.split('/').some((s) => s.startsWith('.') && s !== '.')) {
      notLoaded.push({ path: rel, reason: 'hidden or unsafe path' })
      continue
    }
    if (rel !== 'SKILL.md' && !isReferenceFile(rel)) {
      notLoaded.push({ path: rel, reason: 'not a text reference file (not downloaded, never run)' })
      continue
    }
    if (depth > SKILL_LIMITS.depth) {
      notLoaded.push({ path: rel, reason: 'too deep' })
      continue
    }
    const cap = rel === 'SKILL.md' ? SKILL_LIMITS.skillMd : SKILL_LIMITS.file
    if ((entry.size ?? 0) > cap) {
      notLoaded.push({ path: rel, reason: `larger than ${Math.round(cap / 1024)} KB` })
      continue
    }
    if (files.length >= SKILL_LIMITS.files || files.length + notLoaded.length >= MAX_IMPORT_FILES) {
      notLoaded.push({ path: rel, reason: 'too many files' })
      continue
    }
    if (total + (entry.size ?? 0) > SKILL_LIMITS.totalBytes) {
      notLoaded.push({ path: rel, reason: 'skill is larger than 1 MB in total' })
      continue
    }
    const response = await http.ok({ path: `/repos/${slug}/contents/${encodePath(entry.path)}?ref=${commit}`, headers: { Accept: 'application/vnd.github.raw' }, maxBytes: cap + 1 })
    if (response.truncated) {
      notLoaded.push({ path: rel, reason: `larger than ${Math.round(cap / 1024)} KB` })
      continue
    }
    if (entry.sha && gitBlobSha(response.text) !== entry.sha.toLowerCase()) {
      notLoaded.push({ path: rel, reason: 'content does not match the commit (binary or altered in transit)' })
      continue
    }
    const bytes = Buffer.byteLength(response.text, 'utf8')
    total += bytes
    files.push({ path: rel, text: response.text, bytes })
  }

  const fallback = (dir.split('/').pop() || repo).replace(/[^A-Za-z0-9._-]/g, '-')
  const bundle = buildBundle(files, notLoaded.sort((a, b) => a.path.localeCompare(b.path)), fallback)
  if ('error' in bundle) throw new AppError(`That folder is not a usable skill: ${bundle.error}`, 'invalid')
  return { bundle, repo: `${owner}/${repo}`, commit, path: dir }
}
