import type { SkillImportPreview } from '@shared/skills'
import { Badge } from '@/components/Badge'
import { Sha } from '@/components/Bits'
import { Button } from '@/components/Button'
import { CodeBlock } from '@/components/CodeBlock'
import { Icon } from '@/components/Icon'
import { ListRow } from '@/components/ListRow'
import { MetaRow } from '@/components/MetaRow'
import { Modal } from '@/components/Modal'
import { SectionHeading } from '@/components/SectionHeading'
import { formatBytes } from '@/lib/format'
import { SkillFindings } from './SkillFindings'
import './skills.css'

interface Props {
  /** What `skills.previewImport` returned; the dialog is open while it is set. */
  preview: SkillImportPreview | undefined
  saving: boolean
  /** Why the last save failed. Shown here because the page behind the dialog is inert. */
  error?: string | undefined
  onClose(): void
  /** Saves exactly what is shown (untrusted). */
  onSave(preview: SkillImportPreview): void
}

/** Shows what an import would save, over whatever is behind it, so the list of skills keeps its place. */
export function SkillImportDialog({ preview, saving, error, onClose, onSave }: Props) {
  return (
    <Modal
      open={preview !== undefined}
      onClose={onClose}
      title={preview ? `Import skill “${preview.name}”` : 'Import skill'}
      description="Nothing is saved until you press Save. A skill is text the model will follow; nothing in it is ever run."
      size="lg"
      footer={
        <>
          <Button onClick={onClose}>Cancel</Button>
          <Button variant="primary" icon="download" loading={saving} disabled={!preview || saving} onClick={() => preview && onSave(preview)}>
            Save (untrusted)
          </Button>
        </>
      }
    >
      {preview ? (
        <div className="skill-import__dialog">
          {error ? (
            <div className="callout callout--error" role="alert">
              <Icon name="alert" size={16} />
              <div className="callout__body">{error}</div>
            </div>
          ) : null}
          <MetaRow tone="muted" items={[<Badge key="repo" icon="branch">{preview.repo}</Badge>, <span key="commit">commit <Sha value={preview.commit} /></span>, formatBytes(preview.bytes)]} />
          {preview.description ? <p>{preview.description}</p> : null}
          {preview.replaces ? (
            <div className="callout callout--warning" role="note">
              <Icon name="alert" size={16} />
              <div className="callout__body">An imported skill named “{preview.name}” already exists (commit {preview.replaces.commit.slice(0, 7)}). Saving replaces it and resets its trust.</div>
            </div>
          ) : null}
          <SkillFindings findings={preview.findings} />
          <SectionHeading as="h3" size="sub">Files in the skill</SectionHeading>
          <ul className="skill-files" aria-label="Files in the skill">
            {preview.files.map((f) => (
              <ListRow key={f.path} leading={f.loaded ? 'file' : 'ban'} title={<span className="mono">{f.path}</span>} meta={f.loaded ? formatBytes(f.bytes) : f.note} />
            ))}
          </ul>
          <SectionHeading as="h3" size="sub">SKILL.md</SectionHeading>
          <CodeBlock copy maxHeight="lg" empty="This skill has no text.">{preview.body}</CodeBlock>
        </div>
      ) : null}
    </Modal>
  )
}
