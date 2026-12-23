import { useEffect, useState } from 'react'
import type { SkillSummary } from '@shared/skills'
import { api } from '@/api'
import { Badge } from '@/components/Badge'
import { Button } from '@/components/Button'
import { EmptyState, ErrorState } from '@/components/EmptyState'
import { Modal } from '@/components/Modal'
import { SkeletonBlock } from '@/components/Skeleton'
import { errorMessage } from '@/lib/errors'
import { useAsync } from '@/lib/hooks'
import { toast } from '@/state/toasts'
import { DeepScanPanel } from './DeepScanPanel'
import { ScanBadge } from './SkillFindings'
import { SkillPreviewPane } from './SkillReviewDialog'
import './skills.css'
import { Checkbox } from '@/components/Checkbox'

interface Props {
  /** `undefined` keeps it closed. The skills to go through: a pack, or everything that needs review. */
  skills: SkillSummary[] | undefined
  title: string
  onClose(): void
  /** Something was trusted; refresh the listing. */
  onChanged(): void
}

/**
 * Review a group of skills one by one, or trust the ticked ones in a single step. Each skill can be read in full on the right;
 * unticking leaves a skill out. Trust is still per content hash, and a skill that changed since the listing is refused on its own.
 */
export function PackReviewDialog({ skills, title, onClose, onChanged }: Props) {
  return (
    <Modal open={skills !== undefined} onClose={onClose} title={title} description="Read a skill on the right, then trust it, or tick several and trust them together. Nothing in a skill is ever run." size="xl">
      {skills ? <Body skills={skills} title={title} onClose={onClose} onChanged={onChanged} /> : null}
    </Modal>
  )
}

function Body({ skills, title, onClose, onChanged }: { skills: SkillSummary[]; title: string; onClose(): void; onChanged(): void }) {
  const [trustedNow, setTrustedNow] = useState<ReadonlySet<string>>(new Set())
  const isTrusted = (s: SkillSummary): boolean => s.trusted || trustedNow.has(s.name)
  const [checked, setChecked] = useState<ReadonlySet<string>>(() => new Set(skills.filter((s) => !s.trusted && !s.scan?.high).map((s) => s.name)))
  const [selected, setSelected] = useState(() => (skills.find((s) => !s.trusted) ?? skills[0])?.name)
  /** The skills whose text was shown here: ticking and trusting the rest is allowed, but it is said. */
  const [opened, setOpened] = useState<ReadonlySet<string>>(new Set())
  const [busy, setBusy] = useState(false)
  const [problem, setProblem] = useState<string>()
  const current = skills.find((s) => s.name === selected)
  const { data, error, loading, reload } = useAsync(
    () => (current ? api.skills.preview({ name: current.name, source: current.source }, {}) : Promise.resolve(undefined)),
    [current?.name, current?.source, current?.sha256]
  )

  useEffect(() => {
    if (data && selected) setOpened((now) => (now.has(selected) ? now : new Set(now).add(selected)))
  }, [data, selected])

  const toTrust = skills.filter((s) => checked.has(s.name) && !isTrusted(s))
  const unread = toTrust.filter((s) => !opened.has(s.name)).length
  const remaining = skills.filter((s) => !isTrusted(s)).length

  const advance = (from: string | undefined, trusted: ReadonlySet<string>): void => {
    const at = skills.findIndex((s) => s.name === from)
    const open = (s: SkillSummary): boolean => !s.trusted && !trusted.has(s.name)
    const next = skills.slice(at + 1).find(open) ?? skills.find(open)
    if (next) setSelected(next.name)
  }
  const toggle = (name: string): void =>
    setChecked((now) => {
      const next = new Set(now)
      if (next.has(name)) next.delete(name)
      else next.add(name)
      return next
    })

  const trustCurrent = async (): Promise<void> => {
    if (!current || !data) return
    setBusy(true)
    setProblem(undefined)
    try {
      const summary = await api.skills.trust({ name: current.name, source: current.source }, data.sha256, {})
      toast.successGrouped('skill-trust', (n) => (n === 1 ? 'Skill trusted' : `${n} skills trusted`), `${summary.name} · ${summary.sha256.slice(0, 12)}`)
      const trusted = new Set(trustedNow).add(current.name)
      setTrustedNow(trusted)
      onChanged()
      advance(current.name, trusted)
    } catch (e) {
      setProblem(errorMessage(e))
    } finally {
      setBusy(false)
    }
  }

  const trustTicked = async (): Promise<void> => {
    setBusy(true)
    setProblem(undefined)
    try {
      const results = await api.skills.trustMany(toTrust.map((s) => ({ ref: { name: s.name, source: s.source }, sha256: s.sha256 })), {})
      const done = results.filter((r) => !r.error).map((r) => r.ref.name)
      const failed = results.filter((r) => r.error)
      if (done.length > 0) {
        toast.successGrouped('skill-trust', (n) => (n === 1 ? 'Skill trusted' : `${n} skills trusted`), `${done.length} from ${title}`, done.length)
        setTrustedNow((now) => new Set([...now, ...done]))
        onChanged()
      }
      if (failed.length > 0) setProblem(`${failed.length} not trusted: ${failed.map((r) => `${r.ref.name} (${r.error})`).join('; ')}`)
      else if (remaining - done.length === 0) onClose()
    } catch (e) {
      setProblem(errorMessage(e))
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="pack-review">
      <div className="pack-review__side">
        <p className="muted pack-review__count" role="status">{remaining} of {skills.length} still need review</p>
        {skills.some((s) => s.scan?.high) ? <p className="field__hint">Skills with high findings start unticked: read them, then tick them yourself.</p> : null}
        {skills.some((s) => !isTrusted(s) && s.scan) ? <p className="field__hint">The counts are a hint from the content scan, not a verdict.</p> : null}
        <ul className="skill-list pack-review__list" aria-label="Skills to review">
          {skills.map((s) => (
            <li key={s.name} className="pack-review__item" data-selected={s.name === selected || undefined}>
              <Checkbox aria-label={`Include ${s.name}`} checked={checked.has(s.name) && !isTrusted(s)} disabled={isTrusted(s)} onChange={() => toggle(s.name)} />
              <button type="button" className="pack-review__name" aria-current={s.name === selected} onClick={() => setSelected(s.name)}>
                {s.name}
              </button>
              {isTrusted(s) ? <Badge tone="success" icon="checkCircle">Trusted</Badge> : <ScanBadge scan={s.scan} />}
            </li>
          ))}
        </ul>
      </div>
      <div className="pack-review__main stack">
        {!current ? <EmptyState compact icon="sparkles" title="No skills to review" /> : error ? <ErrorState compact title="Could not read the skill" message={error} onRetry={reload} /> : loading || !data ? <SkeletonBlock rows={6} label="Loading skill" /> : <><SkillPreviewPane data={data} />{current ? <DeepScanPanel skill={{ name: current.name, source: current.source }} query={{}} /> : null}</>}
      </div>
      <div className="pack-review__actions">
        {unread > 0 ? <p className="pack-review__unread" role="status">You have not opened {unread} of the {toTrust.length} selected.</p> : null}
        {problem ? <p className="field__error" role="alert">{problem}</p> : null}
        <Button variant="ghost" onClick={() => advance(selected, trustedNow)} disabled={busy || remaining === 0}>Skip</Button>
        <Button onClick={onClose}>Close</Button>
        <Button icon="shield" loading={busy} disabled={toTrust.length === 0} onClick={() => void trustTicked()}>
          Trust {toTrust.length} selected
        </Button>
        <Button variant="primary" icon="shield" loading={busy} disabled={!current || !data || isTrusted(current)} onClick={() => void trustCurrent()}>
          Trust this and go on
        </Button>
      </div>
    </div>
  )
}
