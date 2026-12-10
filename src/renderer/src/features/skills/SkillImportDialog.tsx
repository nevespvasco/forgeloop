import type { SkillImportPreview } from '@shared/skills'
import { Badge } from '@/components/Badge'
import { Button } from '@/components/Button'
import { Icon } from '@/components/Icon'
import { Modal } from '@/components/Modal'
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
          {error ? <p className="field__error" role="alert">{error}</p> : null}
          <div className="skill-review__meta">
            <Badge icon="branch">{preview.repo}</Badge>
            <span className="mono muted" title={preview.commit}>commit {preview.commit.slice(0, 12)}</span>
            <span className="muted">{formatBytes(preview.bytes)}</span>
          </div>
          {preview.description ? <p>{preview.description}</p> : null}
          {preview.replaces ? (
            <div className="callout callout--warning" role="note">
              <Icon name="alert" size={16} />
              <div className="callout__body">An imported skill named “{preview.name}” already exists (commit {preview.replaces.commit.slice(0, 7)}). Saving replaces it and resets its trust.</div>
            </div>
          ) : null}
          <SkillFindings findings={preview.findings} />
          <h3 className="skill-review__heading">Files in the skill</h3>
          <ul className="skill-files" aria-label="Files in the skill">
            {preview.files.map((f) => (
              <li key={f.path} className={f.loaded ? undefined : 'muted'}>
                <Icon name={f.loaded ? 'file' : 'ban'} size={13} /> <span className="mono">{f.path}</span>{' '}
                <span className="muted">{f.loaded ? formatBytes(f.bytes) : f.note}</span>
              </li>
            ))}
          </ul>
          <h3 className="skill-review__heading">SKILL.md</h3>
          <pre className="skill-review__body" tabIndex={0} aria-label="Contents of SKILL.md">{preview.body}</pre>
        </div>
      ) : null}
    </Modal>
  )
}
