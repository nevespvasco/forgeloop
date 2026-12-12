import type { SkillService } from '../../skills/service'
import type { SkillFinding, SkillRef } from '../../../shared/skills'
import { isAllowedSource, parseRepoPin, trustFromScan, type Severity } from '../../../editions/autopilot/shared/skills-policy'

/**
 * Outside skills for an unattended run (ADR-0101). Only repositories the person listed, pinned to a full commit, are fetched; a skill is
 * trusted only when the optional external scanner ran on its exact content AND neither it nor the built-in scan found anything of
 * medium severity or worse. The skill's text stays untrusted instructions and is never executed. Failure of any step means "not trusted".
 */

const MAX_REPOS = 8
const MAX_SKILLS_PER_REPO = 10

const asSeverity = (s: string): Severity => (s === 'info' || s === 'low' || s === 'medium' || s === 'high' || s === 'critical' ? s : 'critical')
const toScan = (findings: readonly SkillFinding[]) => ({ ok: true, findings: findings.map((f) => ({ severity: asSeverity(f.severity) })) })

export interface AdoptionResult {
  /** Skills now trusted for their exact content, ready to be named in a factory. */
  trusted: string[]
  /** Why each other skill or repository was left out, for the Work screen. */
  skipped: { what: string; why: string }[]
}

export async function adoptExternalSkills(skills: SkillService, allowList: readonly string[]): Promise<AdoptionResult> {
  const result: AdoptionResult = { trusted: [], skipped: [] }
  const scanner = await skills.scannerStatus().catch(() => undefined)
  if (!scanner?.enabled) {
    if (allowList.length) result.skipped.push({ what: 'outside skills', why: 'The skill scanner is off, so nothing outside the project can be trusted.' })
    return result
  }
  for (const entry of allowList.slice(0, MAX_REPOS)) {
    const pin = parseRepoPin(entry)
    if (!pin) {
      result.skipped.push({ what: entry, why: 'Not owner/repo@<full commit>.' })
      continue
    }
    try {
      const urls: string[] = []
      const first = await skills.previewImport(`https://github.com/${pin.owner}/${pin.repo}/tree/${pin.sha}`)
      if ('choices' in first) urls.push(...first.choices.slice(0, MAX_SKILLS_PER_REPO).map((c) => c.url))
      else urls.push(first.url)
      for (const url of urls) {
        const preview = 'token' in first && first.url === url ? first : await skills.previewImport(url)
        if (!('token' in preview)) continue
        if (!isAllowedSource({ owner: pin.owner, repo: pin.repo, sha: preview.commit }, [entry])) {
          result.skipped.push({ what: `${entry} ${preview.name}`, why: 'The commit is not the pinned one.' })
          continue
        }
        if (trustFromScan(toScan(preview.findings ?? [])) === 'rejected') {
          result.skipped.push({ what: preview.name, why: 'The built-in scan found something of medium severity or worse.' })
          continue
        }
        const saved = await skills.commitImport(preview.token)
        const ref: SkillRef = { source: saved.source, name: saved.name }
        const deep = await skills.deepScan(ref).catch(() => undefined)
        if (!deep || trustFromScan(toScan(deep.findings)) === 'rejected') {
          result.skipped.push({ what: saved.name, why: deep ? 'The scanner found something of medium severity or worse.' : 'The scanner did not run.' })
          continue
        }
        await skills.trust(ref, saved.sha256)
        result.trusted.push(saved.name)
      }
    } catch (error) {
      result.skipped.push({ what: entry, why: error instanceof Error ? error.message : 'Could not be fetched.' })
    }
  }
  return result
}
