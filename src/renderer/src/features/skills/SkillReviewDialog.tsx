import { useState } from 'react'
import { SKILL_SOURCE_LABEL } from '@shared/skills-helpers'
import type { SkillPreview, SkillQuery, SkillRef, SkillSummary } from '@shared/skills'
import { api } from '@/api'
import { Badge } from '@/components/Badge'
import { Sha } from '@/components/Bits'
import { Button } from '@/components/Button'
import { CodeBlock } from '@/components/CodeBlock'
import { ErrorState } from '@/components/EmptyState'
import { Icon } from '@/components/Icon'
import { ListRow } from '@/components/ListRow'
import { MetaRow } from '@/components/MetaRow'
import { Modal } from '@/components/Modal'
import { SectionHeading } from '@/components/SectionHeading'
import { SkeletonBlock } from '@/components/Skeleton'
import { errorMessage } from '@/lib/errors'
import { formatBytes } from '@/lib/format'
import { useAsync } from '@/lib/hooks'
import { toast } from '@/state/toasts'
import { DeepScanPanel } from './DeepScanPanel'
import { SkillFindings } from './SkillFindings'
import { TrustBadge } from './TrustBadge'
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
      <MetaRow
        items={[
          <TrustBadge key="trust" trusted={data.trusted} />,
          <Badge key="source">{SKILL_SOURCE_LABEL[data.source]}</Badge>,
          <span key="location" className="mono">{data.location}</span>,
          <span key="sha">sha256 <Sha value={data.sha256} copy /></span>
        ]}
        tone="muted"
       
      />
      {data.description ? <p>{data.description}</p> : null}
      {data.origin ? (
        <MetaRow
          tone="muted"
          items={[
            <span key="origin">Imported from <span className="mono">{data.origin.url}</span>, pinned to commit <Sha value={data.origin.commit} />. It does not update by itself.</span>
          ]}
        />
      ) : null}

      <SkillFindings findings={data.findings} />

      <div>
        <SectionHeading as="h3" size="sub">{`Files that can be inlined (${loaded.length}, ${formatBytes(data.bytes)})`}</SectionHeading>
        <ul className="skill-files" aria-label="Files inlined into the prompt">
          {loaded.map((f) => <ListRow key={f.path} leading="file" title={<span className="mono">{f.path}</span>} meta={formatBytes(f.bytes)} />)}
        </ul>
        {skipped.length > 0 ? (
          <>
            <SectionHeading as="h3" size="sub">{`Not loaded (${skipped.length})`}</SectionHeading>
            <ul className="skill-files" aria-label="Files that are never read or run">
              {skipped.map((f) => <ListRow key={f.path} leading="ban" title={<span className="mono">{f.path}</span>} meta={f.note} />)}
            </ul>
          </>
        ) : null}
      </div>

      <div>
        <SectionHeading as="h3" size="sub">SKILL.md</SectionHeading>
        <CodeBlock copy maxHeight="lg" empty="This skill has no text.">{data.body}</CodeBlock>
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
      {problem ? (
        <div className="callout callout--error" role="alert">
          <Icon name="alert" size={16} />
          <div className="callout__body">{problem}</div>
        </div>
      ) : null}
      <div className="skill-review__actions">
        {data.trusted ? <Button variant="danger" icon="lock" loading={busy} onClick={() => void change(false)}>Withdraw trust</Button> : null}
        <span className="spacer" />
        <Button onClick={onClose}>Close</Button>
        {data.trusted ? null : (
          <Button variant="primary" icon="shield" loading={busy} onClick={() => void change(true)}>Trust this content</Button>
        )}
      </div>
      <MetaRow tone="muted" items={['Trust applies to exactly this content. If the skill changes (even one reference file), it must be reviewed again.']} />
    </div>
  )
}
