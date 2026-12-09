import { randomUUID } from 'node:crypto'
import { mkdir, realpath, rename, rm, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { z } from 'zod'
import type { Factory } from '@shared/domain'
import {
  SKILL_NAME_PATTERN,
  SKILL_SOURCES,
  SkillSourceSchema,
  type ResolvedSkill,
  type SkillImportResult,
  type SkillListing,
  type SkillPreview,
  type SkillProblem,
  type SkillQuery,
  type SkillRef,
  type SkillSource,
  type SkillDeepScan,
  type SkillFinding,
  type SkillScannerStatus,
  type SkillSummary,
  type SkillTrustResult
} from '@shared/skills'
import { AppError } from '../errors'
import { readJson, writeJson } from '../store/fs-util'
import { loadBundle, type SkillBundle } from './bundle'
import { fetchGithubSkill, parseGithubUrl, SeveralSkillsError, type FetchedSkill, type SkillHttp } from './github-import'
import { listDir } from './safe-fs'
import { renderSkill } from './render'
import { countFindings, scanSkillFiles } from '@shared/skill-scan'
import type { SkillScannerSettings } from '@shared/domain'
import { runExternalScan } from './external-scan'
import { SkillTrustStore, trustKey } from './trust'

/** Folders searched inside a project, highest priority first. `.factory/skills` is ours; the others are read for compatibility. */
export const PROJECT_SKILL_DIRS = ['.factory/skills', '.claude/skills', '.agents/skills'] as const

const ImportRecordSchema = z.object({
  name: z.string(),
  url: z.string(),
  repo: z.string(),
  commit: z.string(),
  path: z.string(),
  importedAt: z.number()
})
type ImportRecord = z.infer<typeof ImportRecordSchema>

const RefSchema = z.object({ name: z.string().regex(SKILL_NAME_PATTERN), source: SkillSourceSchema })

export interface SkillServiceDeps {
  /** The app data directory; imported skills live in `<dataDir>/skills`, trust in `<dataDir>/skill-trust.json`. */
  dataDir: string
  homeDir: string
  settings(): Promise<{ userSkillsEnabled: boolean; skillBudgetChars: number; skillScanner: SkillScannerSettings }>
  /** Where the optional scanner's cloud key is kept (the secret store). Without it the scanner has no cloud analyzer. */
  secrets?: { get(key: string): Promise<string | undefined>; has(key: string): Promise<boolean>; set(key: string, value: string): Promise<void>; delete(key: string): Promise<void> }
  /** Replaces the runner of the external scanner (tests). */
  runScanner?: typeof runExternalScan
  /** The integration's host-pinned HTTP layer. Resolves to undefined when GitHub is off or has no credential. */
  http?: () => Promise<SkillHttp | undefined>
  /** Hosts whose links may be imported (default `github.com`). */
  webHosts?: () => Promise<string[]>
}

interface Found {
  ref: SkillRef
  location: string
  scope: string
  bundle: SkillBundle
  shadowedBy?: SkillSource
}

interface Pending {
  fetched: FetchedSkill
  url: string
  expires: number
}

const MAX_TRUST_BATCH = 200
/** The cloud analyzer's key, in the same secret store as the integrations' tokens. */
const SCANNER_SECRET = 'integration:skill-scanner'
/** Scan results by content hash: the same content is scanned once, however often it is listed. */
const SCAN_CACHE_MAX = 300
const PENDING_TTL_MS = 15 * 60_000
const MAX_PENDING = 5

export interface SkillService {
  list(query?: SkillQuery): Promise<SkillListing>
  preview(ref: SkillRef, query?: SkillQuery): Promise<SkillPreview>
  trust(ref: SkillRef, sha256: string, query?: SkillQuery): Promise<SkillSummary>
  untrust(ref: SkillRef, query?: SkillQuery): Promise<SkillSummary>
  trustMany(items: { ref: SkillRef; sha256: string }[], query?: SkillQuery): Promise<SkillTrustResult[]>
  scannerStatus(): Promise<SkillScannerStatus>
  setScannerToken(token: string): Promise<SkillScannerStatus>
  clearScannerToken(): Promise<SkillScannerStatus>
  deepScan(ref: SkillRef, query?: SkillQuery): Promise<SkillDeepScan>
  previewImport(url: string): Promise<SkillImportResult>
  commitImport(token: string): Promise<SkillSummary>
  removeImported(name: string): Promise<void>
  /** For the engine: the skills a step asked for, as budgeted text plus their hash and trust state. */
  resolveForRun(factory: Factory, names: readonly string[]): Promise<ResolvedSkill[]>
}

export function createSkillService(deps: SkillServiceDeps): SkillService {
  const importedRoot = join(deps.dataDir, 'skills')
  const importsFile = join(deps.dataDir, 'skills.imports.json')
  const trustStore = new SkillTrustStore(join(deps.dataDir, 'skill-trust.json'))
  const pending = new Map<string, Pending>()

  const records = async (): Promise<ImportRecord[]> => {
    const parsed = z.array(ImportRecordSchema).safeParse((await readJson(importsFile).catch(() => undefined)) ?? [])
    return parsed.success ? parsed.data : []
  }

  /** Everything discoverable for this query, with each skill read once (so the hash and the text come from the same bytes). */
  async function discover(query: SkillQuery): Promise<{ found: Found[]; problems: SkillProblem[]; userSkills: SkillListing['userSkills'] }> {
    const settings = await deps.settings()
    const allowUser = settings.userSkillsEnabled || query.allowUserSkills === true
    const problems: SkillProblem[] = []
    const found: Found[] = []
    let userSkills: SkillListing['userSkills'] = allowUser ? 'enabled' : 'disabled'

    const scan = async (root: string, dirRel: string, source: SkillSource, scope: string, label: (folder: string) => string): Promise<boolean> => {
      const listing = await listDir(root, dirRel)
      if (!listing) return false
      for (const link of listing.links) problems.push({ location: label(link), message: 'Skipped: symbolic links are never followed.' })
      for (const entry of listing.entries) {
        if (entry.kind !== 'dir') continue
        const relDir = dirRel === '' ? entry.name : `${dirRel}/${entry.name}`
        const bundle = await loadBundle(root, relDir, entry.name)
        if ('error' in bundle) {
          if (bundle.error !== 'SKILL.md not found.') problems.push({ location: label(entry.name), message: bundle.error })
          continue
        }
        found.push({ ref: { name: bundle.name, source }, location: label(entry.name), scope, bundle })
        // Remember where it came from for later reads is not needed: bundles are kept in memory.
      }
      return true
    }

    if (query.projectPath) {
      const projectReal = await realpath(query.projectPath).catch(() => null)
      if (projectReal) for (const dir of PROJECT_SKILL_DIRS) await scan(projectReal, dir, 'project', projectReal, (f) => `${dir}/${f}`)
    }
    if (allowUser) {
      const present = await scan(join(deps.homeDir, '.claude', 'skills'), '', 'user', '', (f) => `~/.claude/skills/${f}`)
      if (!present) userSkills = 'missing'
    }
    await scan(importedRoot, '', 'imported', '', (f) => `imported/${f}`)

    // Name clashes: the highest source wins (project > user > imported); within a source the earlier folder wins.
    const rank = (s: Found): number => SKILL_SOURCES.indexOf(s.ref.source)
    const winners = new Map<string, Found>()
    const ordered = [...found].sort((a, b) => rank(a) - rank(b))
    for (const skill of ordered) {
      const winner = winners.get(skill.ref.name)
      if (!winner) winners.set(skill.ref.name, skill)
      else skill.shadowedBy = winner.ref.source
    }
    return { found: ordered, problems, userSkills }
  }

  let scanChain: Promise<void> = Promise.resolve()
  const scannerStatus = async (): Promise<SkillScannerStatus> => {
    const settings = (await deps.settings()).skillScanner
    const hasToken = (await deps.secrets?.has(SCANNER_SECRET)) ?? false
    const ready = settings.enabled && (!settings.cloud || hasToken)
    const detail = !settings.enabled
      ? 'The skill scanner is switched off. Nothing is run or sent.'
      : settings.cloud && !hasToken
        ? 'The cloud analyzer is on but has no key yet.'
        : settings.cloud
          ? 'On. A deep scan also sends the skill’s text to the cloud analyzer.'
          : 'On, offline: a deep scan runs the installed scanner locally.'
    return { enabled: settings.enabled, command: settings.command, cloud: settings.cloud, hasToken, ready, detail }
  }

  const scanCache = new Map<string, SkillFinding[]>()
  const findingsOf = (bundle: SkillBundle): SkillFinding[] => {
    const cached = scanCache.get(bundle.sha256)
    if (cached) return cached
    const findings = scanSkillFiles(bundle.files)
    if (scanCache.size >= SCAN_CACHE_MAX) scanCache.delete(scanCache.keys().next().value as string)
    scanCache.set(bundle.sha256, findings)
    return findings
  }

  async function summarize(skill: Found, imports: readonly ImportRecord[]): Promise<SkillSummary> {
    const origin = skill.ref.source === 'imported' ? imports.find((r) => r.name === skill.ref.name) : undefined
    return {
      ...skill.ref,
      description: skill.bundle.description,
      sha256: skill.bundle.sha256,
      location: skill.location,
      fileCount: skill.bundle.files.length,
      bytes: skill.bundle.bytes,
      trusted: await trustStore.isTrusted(trustKey(skill.ref.source, skill.scope, skill.ref.name), skill.bundle.sha256),
      ...(skill.shadowedBy ? { shadowedBy: skill.shadowedBy } : {}),
      ...(findingsOf(skill.bundle).length > 0 ? { scan: countFindings(findingsOf(skill.bundle)) } : {}),
      ...(origin ? { origin: { url: origin.url, commit: origin.commit, path: origin.path, importedAt: origin.importedAt, repo: origin.repo } } : {})
    }
  }

  const parseRef = (ref: SkillRef): SkillRef => {
    const parsed = RefSchema.safeParse(ref)
    if (!parsed.success) throw new AppError('That is not a valid skill reference.', 'invalid')
    return parsed.data
  }

  async function locate(ref: SkillRef, query: SkillQuery): Promise<Found> {
    const wanted = parseRef(ref)
    const { found } = await discover(query)
    const hit = found.find((s) => s.ref.name === wanted.name && s.ref.source === wanted.source)
    if (!hit) throw new AppError(`Skill "${wanted.name}" was not found (it may have been removed or changed).`, 'not-found')
    return hit
  }

  const previewOf = (summary: SkillSummary, bundle: SkillBundle): SkillPreview => ({
    ...summary,
    body: bundle.body,
    findings: findingsOf(bundle),
    files: [
      ...bundle.files.map((f) => ({ path: f.path, bytes: f.bytes, loaded: true })),
      ...bundle.notLoaded.map((n) => ({ path: n.path, bytes: 0, loaded: false, note: n.reason }))
    ]
  })

  return {
    async list(query = {}) {
      const { found, problems, userSkills } = await discover(query)
      const imports = await records()
      return { skills: await Promise.all(found.map((s) => summarize(s, imports))), problems, userSkills }
    },

    async preview(ref, query = {}) {
      const skill = await locate(ref, query)
      return previewOf(await summarize(skill, await records()), skill.bundle)
    },

    async trust(ref, sha256, query = {}) {
      const skill = await locate(ref, query)
      if (skill.bundle.sha256 !== sha256) throw new AppError(`Skill "${skill.ref.name}" changed since you reviewed it. Review it again before trusting it.`, 'invalid')
      await trustStore.trust(trustKey(skill.ref.source, skill.scope, skill.ref.name), sha256)
      return summarize(skill, await records())
    },

    async trustMany(items, query = {}) {
      if (!Array.isArray(items) || items.length > MAX_TRUST_BATCH) throw new AppError(`Trust at most ${MAX_TRUST_BATCH} skills at a time.`, 'invalid')
      const { found } = await discover(query)
      const imports = await records()
      const results: SkillTrustResult[] = []
      const accepted: { key: string; sha256: string }[] = []
      const accepts: { index: number; skill: Found }[] = []
      for (const item of items) {
        const parsed = RefSchema.safeParse(item?.ref)
        const ref = parsed.success ? parsed.data : { name: '', source: 'imported' as const }
        const skill = parsed.success ? found.find((s) => s.ref.name === ref.name && s.ref.source === ref.source) : undefined
        if (!skill) results.push({ ref, error: 'That skill was not found (it may have been removed or changed).' })
        else if (typeof item.sha256 !== 'string' || skill.bundle.sha256 !== item.sha256) results.push({ ref, error: `Skill "${ref.name}" changed since you reviewed it. Review it again before trusting it.` })
        else {
          accepted.push({ key: trustKey(skill.ref.source, skill.scope, skill.ref.name), sha256: item.sha256 })
          accepts.push({ index: results.length, skill })
          results.push({ ref })
        }
      }
      await trustStore.trustMany(accepted)
      for (const { index, skill } of accepts) {
        const prior = results[index]
        if (prior) results[index] = { ref: prior.ref, skill: await summarize(skill, imports) }
      }
      return results
    },

    async scannerStatus() {
      return scannerStatus()
    },

    async setScannerToken(token) {
      const value = typeof token === 'string' ? token.trim() : ''
      if (!deps.secrets) throw new AppError('There is no place to keep the key on this computer.', 'config')
      if (!value || value.length > 600 || /\s/.test(value)) throw new AppError('That does not look like an API key (it is empty, has spaces or is far too long).', 'invalid')
      await deps.secrets.set(SCANNER_SECRET, value)
      return scannerStatus()
    },

    async clearScannerToken() {
      await deps.secrets?.delete(SCANNER_SECRET)
      return scannerStatus()
    },

    async deepScan(ref, query = {}) {
      const settings = (await deps.settings()).skillScanner
      if (!settings.enabled) throw new AppError('The skill scanner is switched off. Turn it on in Settings → Skills.', 'config')
      const token = settings.cloud ? await deps.secrets?.get(SCANNER_SECRET) : undefined
      const skill = await locate(ref, query)
      // One at a time: the scanner is a heavy program, and a pack must not start dozens of them.
      const run = scanChain.then(() => (deps.runScanner ?? runExternalScan)({ command: settings.command, files: skill.bundle.files, cloud: settings.cloud, token }))
      scanChain = run.then(() => undefined, () => undefined)
      const report = await run
      return { ...report, cloud: settings.cloud }
    },

    async untrust(ref, query = {}) {
      const skill = await locate(ref, query)
      await trustStore.clear(trustKey(skill.ref.source, skill.scope, skill.ref.name))
      return summarize(skill, await records())
    },

    async previewImport(url) {
      if (typeof url !== 'string' || url.length > 500) throw new AppError('Enter a GitHub link to a skill folder.', 'invalid')
      const http = await deps.http?.()
      if (!http) throw new AppError('Importing skills needs the GitHub connection. Add the GitHub host and token in Settings → Integrations first.', 'config')
      const target = parseGithubUrl(url, (await deps.webHosts?.()) ?? ['github.com'])
      let fetched: FetchedSkill
      try {
        fetched = await fetchGithubSkill(http, target)
      } catch (e) {
        if (!(e instanceof SeveralSkillsError)) throw e
        // Links built here, from the parsed URL's own host, so picking one cannot point anywhere else.
        const origin = new URL(url.trim()).origin
        const repoPath = `${encodeURIComponent(target.owner)}/${encodeURIComponent(target.repo)}`
        return {
          kind: 'choose',
          repo: `${target.owner}/${target.repo}`,
          commit: e.commit,
          choices: e.folders.map((path) => ({ path, url: `${origin}/${repoPath}/tree/${e.commit}/${path.split('/').map(encodeURIComponent).join('/')}` })),
          truncated: e.truncated
        }
      }

      const now = Date.now()
      for (const [token, p] of pending) if (p.expires < now) pending.delete(token)
      while (pending.size >= MAX_PENDING) pending.delete(pending.keys().next().value as string)
      const token = randomUUID()
      pending.set(token, { fetched, url: url.trim(), expires: now + PENDING_TTL_MS })

      const { bundle } = fetched
      const existing = (await records()).find((r) => r.name === bundle.name)
      const current = existing ? (await loadBundle(importedRoot, bundle.name, bundle.name).catch(() => undefined)) : undefined
      return {
        token,
        name: bundle.name,
        description: bundle.description,
        url: url.trim(),
        repo: fetched.repo,
        commit: fetched.commit,
        path: fetched.path,
        sha256: bundle.sha256,
        bytes: bundle.bytes,
        body: bundle.body,
        findings: findingsOf(bundle),
        files: [
          ...bundle.files.map((f) => ({ path: f.path, bytes: f.bytes, loaded: true })),
          ...bundle.notLoaded.map((n) => ({ path: n.path, bytes: 0, loaded: false, note: n.reason }))
        ],
        ...(existing ? { replaces: { commit: existing.commit, sha256: current && !('error' in current) ? current.sha256 : '' } } : {})
      }
    },

    async commitImport(token) {
      const entry = typeof token === 'string' ? pending.get(token) : undefined
      if (!entry || entry.expires < Date.now()) {
        pending.delete(token)
        throw new AppError('That import preview expired. Preview the skill again.', 'not-found')
      }
      pending.delete(token)
      const { bundle, repo, commit, path } = entry.fetched
      if (!SKILL_NAME_PATTERN.test(bundle.name)) throw new AppError('Invalid skill name.', 'invalid')

      // Write beside the final folder and swap, so a failure never leaves half a skill behind.
      const final = join(importedRoot, bundle.name)
      const staging = `${final}.tmp-${randomUUID().slice(0, 8)}`
      await rm(staging, { recursive: true, force: true })
      try {
        for (const file of bundle.files) {
          const target = join(staging, ...file.path.split('/'))
          await mkdir(dirname(target), { recursive: true })
          await writeFile(target, file.text, { encoding: 'utf8', mode: 0o600 })
        }
        await rm(final, { recursive: true, force: true })
        await rename(staging, final)
      } finally {
        await rm(staging, { recursive: true, force: true }).catch(() => undefined)
      }

      const next: ImportRecord = { name: bundle.name, url: entry.url, repo, commit, path, importedAt: Date.now() }
      await writeJson(importsFile, [...(await records()).filter((r) => r.name !== bundle.name), next])
      // An import is untrusted, always: even when the same name or content was trusted before.
      await trustStore.clear(trustKey('imported', '', bundle.name))

      const { found } = await discover({})
      const saved = found.find((s) => s.ref.source === 'imported' && s.ref.name === bundle.name)
      if (!saved) throw new AppError('The skill was saved but could not be read back.', 'unknown')
      return summarize(saved, await records())
    },

    async removeImported(name) {
      if (typeof name !== 'string' || !SKILL_NAME_PATTERN.test(name)) throw new AppError('Invalid skill name.', 'invalid')
      await rm(join(importedRoot, name), { recursive: true, force: true })
      await writeJson(importsFile, (await records()).filter((r) => r.name !== name))
      await trustStore.clear(trustKey('imported', '', name))
    },

    async resolveForRun(factory, names) {
      const unique = [...new Set(names)]
      if (unique.length === 0) return []
      const settings = await deps.settings()
      const allowUser = settings.userSkillsEnabled || factory.allowUserSkills === true
      const { found } = await discover({ projectPath: factory.context.projectPath, allowUserSkills: allowUser })
      const perSkill = Math.floor(settings.skillBudgetChars / unique.length)
      const resolved: ResolvedSkill[] = []
      for (const name of unique) {
        const skill = found.find((s) => s.ref.name === name && !s.shadowedBy)
        if (!skill) {
          const where = allowUser ? '' : ' Your own skills are off; enable them in Settings → Skills or for this factory.'
          throw new AppError(
            `Skill "${name}" was not found in this project (${PROJECT_SKILL_DIRS.join(', ')}), your enabled skills or the imported skills.${where}`,
            'not-found'
          )
        }
        const rendered = renderSkill(skill.bundle, perSkill)
        resolved.push({
          ...skill.ref,
          sha256: skill.bundle.sha256,
          trusted: await trustStore.isTrusted(trustKey(skill.ref.source, skill.scope, skill.ref.name), skill.bundle.sha256),
          text: rendered.text,
          fileCount: rendered.files.length,
          truncated: rendered.truncated
        })
      }
      return resolved
    }
  }
}
