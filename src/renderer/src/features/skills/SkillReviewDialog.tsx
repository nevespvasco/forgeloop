import { useState } from 'react'
import { SKILL_SOURCE_LABEL } from '@shared/skills-helpers'
import type { SkillPreview, SkillQuery, SkillRef, SkillSummary } from '@shared/skills'
import { api } from '@/api'
import { Badge } from '@/components/Badge'
import { Button } from '@/components/Button'
import { ErrorState } from '@/components/EmptyState'
import { Icon } from '@/components/Icon'
import { Modal } from '@/components/Modal'
import { SkeletonBlock } from '@/components/Skeleton'
import { errorMessage } from '@/lib/errors'
import { formatBytes } from '@/lib/format'
import { useAsync } from '@/lib/hooks'
import { toast } from '@/state/toasts'
import { DeepScanPanel } from './DeepScanPanel'
import { SkillFindings } from './SkillFindings'
import './skills.css'

interface Props {
  skill: SkillRef | undefined
  query: SkillQuery
  onClose(): void
  /** Trust changed; refresh any listing. */
  onChanged(summary: SkillSummary): void
}

/** Shows exactly what would be inlined and lets the user trust that content (by hash) or withdraw trust. */
export function SkillReviewDialog({ skill, query, onClose, onChanged }: Props) {
  return (
    <Modal
      open={skill !== undefined}
      onClose={onClose}
      title={skill ? `Review skill “${skill.name}”` : 'Review skill'}
      description="A skill is text the model will follow. Nothing in it is ever run."
      size="lg"
    >
      {skill ? <Body key={`${skill.source}:${skill.name}`} skill={skill} query={query} onClose={onClose} onChanged={onChanged} /> : null}
    </Modal>
  )
}

/** What a skill is, where it came from and the exact text and files the model would get. Shared by the single and the pack review. */
export function SkillPreviewPane({ data }: { data: SkillPreview }) {
  const loaded = data.files.filter((f) => f.loaded)
  const skipped = data.files.filter((f) => !f.loaded)
  return (
    <>
      <div className="skill-review__meta">
        <Badge tone={data.trusted ? 'success' : 'warning'} icon={data.trusted ? 'checkCircle' : 'alert'}>{data.trusted ? 'Trusted content' : 'Not trusted yet'}</Badge>
        <Badge>{SKILL_SOURCE_LABEL[data.source]}</Badge>
        <span className="muted mono">{data.location}</span>
        <span className="muted mono" title={data.sha256}>sha256 {data.sha256.slice(0, 12)}</span>
      </div>
      {data.description ? <p>{data.description}</p> : null}
      {data.origin ? (
        <p className="muted">Imported from <span className="mono">{data.origin.url}</span>, pinned to commit <span className="mono">{data.origin.commit.slice(0, 12)}</span>. It does not update by itself.</p>
      ) : null}

      <SkillFindings findings={data.findings} />

      <div>
        <h3 className="skill-review__heading">Files that can be inlined ({loaded.length}, {formatBytes(data.bytes)})</h3>
        <ul className="skill-files" aria-label="Files inlined into the prompt">
          {loaded.map((f) => <li key={f.path}><Icon name="file" size={13} /> <span className="mono">{f.path}</span> <span className="muted">{formatBytes(f.bytes)}</span></li>)}
        </ul>
        {skipped.length > 0 ? (
          <>
            <h3 className="skill-review__heading">Not loaded ({skipped.length})</h3>
            <ul className="skill-files skill-files--skipped" aria-label="Files that are never read or run">
              {skipped.map((f) => <li key={f.path}><Icon name="ban" size={13} /> <span className="mono">{f.path}</span> <span className="muted">{f.note}</span></li>)}
            </ul>
          </>
        ) : null}
      </div>

      <div>
        <h3 className="skill-review__heading">SKILL.md</h3>
        <pre className="skill-review__body" tabIndex={0} aria-label="Contents of SKILL.md">{data.body}</pre>
      </div>
    </>
  )
}

function Body({ skill, query, onClose, onChanged }: { skill: SkillRef; query: SkillQuery; onClose(): void; onChanged(summary: SkillSummary): void }) {
  const { data, error, loading, reload } = useAsync(() => api.skills.preview(skill, query), [skill.name, skill.source, query.projectPath, query.allowUserSkills])
  const [busy, setBusy] = useState(false)
  const [problem, setProblem] = useState<string>()

  if (error) return <ErrorState compact title="Could not read the skill" message={error} onRetry={reload} />
  if (loading || !data) return <SkeletonBlock rows={6} label="Loading skill" />

  const change = async (trust: boolean): Promise<void> => {
    setBusy(true)
    setProblem(undefined)
    try {
      const summary = trust ? await api.skills.trust(skill, data.sha256, query) : await api.skills.untrust(skill, query)
      onChanged(summary)
      const detail = `${summary.name} · ${summary.sha256.slice(0, 12)}`
      if (trust) toast.successGrouped('skill-trust', (n) => (n === 1 ? 'Skill trusted' : `${n} skills trusted`), detail)
      else toast.success('Trust withdrawn', detail)
      if (trust) onClose()
      else reload()
    } catch (e) {
      setProblem(errorMessage(e))
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="skill-review stack">
      <SkillPreviewPane data={data} />
      <DeepScanPanel skill={skill} query={query} />
      {problem ? <p className="field__error" role="alert">{problem}</p> : null}
      <div className="skill-review__actions">
        {data.trusted ? <Button variant="danger" icon="lock" loading={busy} onClick={() => void change(false)}>Withdraw trust</Button> : null}
        <span className="spacer" />
        <Button onClick={onClose}>Close</Button>
        {data.trusted ? null : (
          <Button variant="primary" icon="shield" loading={busy} onClick={() => void change(true)}>Trust this content</Button>
        )}
      </div>
      <p className="field__hint">Trust applies to exactly this content. If the skill changes (even one reference file), it must be reviewed again.</p>
    </div>
  )
}
