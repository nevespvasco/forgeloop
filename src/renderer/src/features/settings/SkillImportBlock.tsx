import { useEffect, useRef, useState } from 'react'
import type { SkillImportChoice, SkillImportPreview } from '@shared/skills'
import { api } from '@/api'
import { Badge } from '@/components/Badge'
import { Button } from '@/components/Button'
import { TextInput } from '@/components/Fields'
import { useImportJob } from '@/features/skills/importJob'
import { SkillImportDialog } from '@/features/skills/SkillImportDialog'
import { errorMessage } from '@/lib/errors'
import { toast } from '@/state/toasts'

export const SKILL_URL_ID = 'skill-url'

/** Import from a GitHub link: find what is there, look at it, save it for review. */
export function SkillImportBlock({ onSaved }: { onSaved(): void }) {
  const job = useImportJob()
  const { url, choices, rows, batch, finding, error } = job
  const [busy, setBusy] = useState<string>()
  const [localError, setLocalError] = useState<string>()
  /** The preview shown in the dialog, and the list row it came from (none for a link to a single skill). */
  const [dialog, setDialog] = useState<{ preview: SkillImportPreview; path?: string }>()
  const [dialogError, setDialogError] = useState<string>()
  const working = busy !== undefined || batch !== undefined || finding
  const reload = useRef(onSaved)
  reload.current = onSaved

  // The job lives outside this screen: showing it again picks up where it is, and tells it a person is here to answer.
  useEffect(() => job.attach(), [job.attach])
  const firstVersion = useRef(job.savedVersion)
  useEffect(() => {
    if (job.savedVersion !== firstVersion.current) reload.current()
  }, [job.savedVersion])

  const find = async (target: string): Promise<void> => {
    setLocalError(undefined)
    const single = await job.find(target)
    if (single) {
      setDialogError(undefined)
      setDialog({ preview: single })
    }
  }

  const preview = async (choice: SkillImportChoice): Promise<void> => {
    setBusy(choice.url)
    setLocalError(undefined)
    try {
      const result = await api.skills.previewImport(choice.url)
      if ('choices' in result) setLocalError('That folder holds several skills. Open it on its own to import them.')
      else {
        setDialogError(undefined)
        setDialog({ preview: result, path: choice.path })
      }
    } catch (e) {
      setLocalError(errorMessage(e))
    } finally {
      setBusy(undefined)
    }
  }

  const saveFromDialog = async (shown: SkillImportPreview): Promise<void> => {
    setBusy('save')
    setDialogError(undefined)
    try {
      const saved = await api.skills.commitImport(shown.token)
      toast.success('Skill saved for review', `${saved.name} · review it, then trust it to use it`)
      if (dialog?.path) job.setRow(dialog.path, { status: 'saved' })
      else job.setUrl('')
      setDialog(undefined)
      onSaved()
    } catch (e) {
      setDialogError(errorMessage(e))
    } finally {
      setBusy(undefined)
    }
  }

  const savedCount = Object.values(rows).filter((r) => r.status === 'saved').length
  const shownError = localError ?? error

  return (
    <section className="settings-part" aria-label="Import a skill from GitHub">
      <h2>Import a skill from GitHub</h2>
      <form
        className="skill-import__form"
        onSubmit={(e) => {
          e.preventDefault()
          if (url.trim()) void find(url.trim())
        }}
      >
        <TextInput id={SKILL_URL_ID} aria-label="GitHub link to a repository or skill folder" type="url" inputMode="url" spellCheck={false} placeholder="https://github.com/owner/repo" value={url} onChange={(e) => job.setUrl(e.target.value)} />
        <Button type="submit" variant="primary" icon="search" loading={finding} disabled={!url.trim() || working}>Find skills</Button>
      </form>
      <p className="field__hint">Only text files are downloaded, at the exact commit you see; scripts never are. An imported skill never updates by itself.</p>
      {shownError ? <p className="field__error" role="alert">{shownError}</p> : null}
      {choices ? (
        <div className="skill-import__found" role="region" aria-label="Skills found at that link">
          <div className="skill-import__bar">
            <div className="skill-review__meta">
              <strong>{choices.choices.length}{choices.truncated ? '+' : ''} skills found</strong>
              <span className="muted">{choices.repo}</span>
              <span className="mono muted" title={choices.commit}>commit {choices.commit.slice(0, 12)}</span>
            </div>
            {batch ? (
              <>
                <span className="muted" role="status">Saving {Math.min(batch.done + 1, batch.total)} of {batch.total}. It carries on if you open another page.</span>
                <Button size="sm" icon="stop" onClick={() => job.stop()}>Stop</Button>
              </>
            ) : (
              <Button size="sm" icon="download" disabled={working || savedCount === choices.choices.length} onClick={() => void job.saveAll()}>Save all for review</Button>
            )}
          </div>
          <ul className="skill-list skill-list--rows skill-list--bounded" aria-label="Skills to import">
            {choices.choices.map((c) => {
              const name = c.path.split('/').pop() ?? c.path
              const parent = c.path.slice(0, -name.length).replace(/\/$/, '')
              const row = rows[c.path]
              return (
                <li key={c.path} className="skill-row">
                  <span className="skill-row__text">
                    <span className="skill-row__name">{name}</span>
                    {parent ? <span className="skill-row__desc mono">{parent}</span> : null}
                    {row?.status === 'failed' ? <span className="field__error" role="alert">Not saved: {row.error ?? 'unknown error'}</span> : null}
                  </span>
                  <span className="skill-row__badges">
                    {row?.status === 'saved' ? <Badge tone="success" icon="checkCircle">Saved</Badge> : null}
                    <Button size="sm" aria-label={`Preview skill ${name}`} loading={busy === c.url} disabled={working || row?.status === 'saving'} onClick={() => void preview(c)}>Preview</Button>
                    {row?.status === 'saved' ? null : (
                      <Button size="sm" aria-label={`Save skill ${name} for review`} loading={row?.status === 'saving'} disabled={working} onClick={() => void job.saveOne(c)}>
                        {row?.status === 'failed' ? 'Try again' : 'Save for review'}
                      </Button>
                    )}
                  </span>
                </li>
              )
            })}
          </ul>
          {choices.truncated ? <p className="field__hint">Only the first {choices.choices.length} are listed. Paste a link to a deeper folder to see the rest.</p> : null}
        </div>
      ) : null}
      <SkillImportDialog
        preview={dialog?.preview}
        saving={busy === 'save'}
        error={dialogError}
        onClose={() => {
          if (busy !== 'save') setDialog(undefined)
        }}
        onSave={(p) => void saveFromDialog(p)}
      />
    </section>
  )
}
