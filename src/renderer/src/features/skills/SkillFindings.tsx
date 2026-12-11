import type { SkillFinding, SkillFindingSeverity, SkillScanCounts } from '@shared/skills'
import { describeCounts } from '@shared/skill-scan'
import { Badge, type Tone } from '@/components/Badge'
import { MetaRow } from '@/components/MetaRow'
import { SectionHeading } from '@/components/SectionHeading'
import './skills.css'

const TONE: Record<SkillFindingSeverity, Tone> = { high: 'error', medium: 'warning', low: 'neutral' }

/** The scan's counts as one badge, e.g. `2 high · 1 medium`; nothing when it found nothing. */
export function ScanBadge({ scan }: { scan: SkillScanCounts | undefined }) {
  const text = describeCounts(scan)
  if (!scan || !text) return null
  const tone: Tone = scan.high > 0 ? 'error' : scan.medium > 0 ? 'warning' : 'neutral'
  return (
    <Badge tone={tone} icon="alert" title="Lines the content scan wants you to read before trusting. A hint, not a verdict.">
      {text}
    </Badge>
  )
}

/** Where the content scan says to look, with the line. Shown above the files so it is read before the text. */
export function SkillFindings({ findings, title }: { findings: readonly SkillFinding[] | undefined; title?: string }) {
  if (!findings || findings.length === 0) return null
  return (
    <div className="skill-findings" role="region" aria-label="Content scan findings">
      <SectionHeading as="h3" size="sub">{title ?? `Read these lines first (${findings.length})`}</SectionHeading>
      <ul className="skill-findings__list">
        {findings.map((f, i) => (
          <li key={`${f.rule}:${f.file}:${f.line}:${i}`} className="skill-findings__item" data-severity={f.severity}>
            <Badge tone={TONE[f.severity]}>{f.severity}</Badge>{' '}
            <span>{f.message}</span>{' '}
            <MetaRow tone="muted" mono items={[`${f.file}:${f.line}`]} />
            <code className="skill-findings__excerpt">{f.excerpt}</code>
          </li>
        ))}
      </ul>
      <MetaRow tone="muted" items={['The scan reads text for risky patterns. Finding nothing does not make a skill safe, and a finding is not proof of harm.']} />
    </div>
  )
}
