import { CardHeader, DataTable, type DataTableColumn } from '@nevespvasco/dark-ui-kit'
import { useEffect, useRef, useState } from 'react'
import { describeCounts } from '@shared/skill-scan'
import { SKILL_SOURCE_LABEL, MAX_SKILL_BUDGET_CHARS, MIN_SKILL_BUDGET_CHARS } from '@shared/skills-helpers'
import type { SkillImportChoice, SkillImportPreview, SkillRef, SkillSummary } from '@shared/skills'
import { api } from '@/api'
import { Badge } from '@/components/Badge'
import { Button } from '@/components/Button'
import { EmptyState, ErrorState } from '@/components/EmptyState'
import { Field, NumberField, Switch, TextInput } from '@/components/Fields'
import { SearchInput } from '@/components/SearchInput'
import { SkeletonBlock } from '@/components/Skeleton'
import { useImportJob } from '@/features/skills/importJob'
import { groupPacks, reviewQueue } from '@/features/skills/packs'
import { ScannerSettings } from '@/features/skills/ScannerSettings'
import { ScanBadge } from '@/features/skills/SkillFindings'
import { PackReviewDialog } from '@/features/skills/PackReviewDialog'
import { SkillImportDialog } from '@/features/skills/SkillImportDialog'
import { SkillReviewDialog } from '@/features/skills/SkillReviewDialog'
import { useSkillListing } from '@/features/skills/useSkillListing'
import { errorMessage } from '@/lib/errors'
import { filterByWords, LIST_FILTER_THRESHOLD } from '@/lib/listFilter'
import { useCatalog } from '@/state/catalog'
import { confirm } from '@/state/confirm'
import { saveSettings } from '@/state/theme'
import { toast } from '@/state/toasts'
import '@/features/skills/skills.css'
import { InfoTip } from '@/components/InfoTip'
import { Card } from '@/components/Card'

/** A list of skills as the kit's table: what it is, where it stands (trusted, or needs review and what the scan found), and what to do. */
function SkillTable({ label, skills, source, onReview, onTrust, onRemove }: { label: string; skills: readonly SkillSummary[]; source: SkillSummary['source']; onReview(skill: SkillSummary): void; onTrust(skill: SkillSummary): void; onRemove?(skill: SkillSummary): void }) {
  const columns: DataTableColumn<SkillSummary>[] = [
    {
      id: 'skill',
      header: 'Skill',
      width: '46%',
      cell: (skill) => (
        <span className="skill-row__text">
          <span className="skill-row__name">{skill.name}</span>
          <span className="skill-row__desc" title={skill.description}>{skill.description || 'No description.'}</span>
          <span className="skill-row__desc mono">{skill.origin ? `${skill.origin.url} @ ${skill.origin.commit.slice(0, 7)}` : skill.location}</span>
        </span>
      ),
      sortValue: (skill) => skill.name
    },
    {
      id: 'status',
      header: 'Status',
      width: '18%',
      cell: (skill) => (
        <span className="skill-row__badges">
          <Badge tone={skill.trusted ? 'success' : 'warning'} icon={skill.trusted ? 'checkCircle' : 'alert'}>{skill.trusted ? 'Trusted' : 'Needs review'}</Badge>
          {skill.trusted ? null : <ScanBadge scan={skill.scan} />}
        </span>
      ),
      sortValue: (skill) => (skill.trusted ? 1 : 0)
    },
    {
      id: 'actions',
      header: <span className="sr-only">Actions</span>,
      cell: (skill) => (
        <span className="skill-row__badges">
          <Button size="sm" variant="ghost" icon="eye" aria-label={`Review skill ${skill.name}`} onClick={() => onReview(skill)}>Review</Button>
          {!skill.trusted ? <Button size="sm" icon="shield" aria-label={`Trust skill ${skill.name}`} onClick={() => onTrust(skill)}>Trust</Button> : null}
          {onRemove ? <Button size="sm" variant="danger" icon="trash" aria-label={`Remove imported skill ${skill.name}`} onClick={() => onRemove(skill)}>Remove</Button> : null}
        </span>
      )
    }
  ]
  return (
    <div className="skill-table" aria-label={label} data-source={source}>
      <DataTable<SkillSummary> className="skill-table__table" columns={columns} rows={[...skills]} getRowId={(skill) => `${skill.source}:${skill.name}`} />
    </div>
  )
}

function ImportPanel({ onSaved }: { onSaved(): void }) {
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
      toast.success('Skill imported', `${saved.name} · review it, then trust it to use it`)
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
    <Card as="section"  aria-label="Import a skill from GitHub">
      <CardHeader title="Import a skill from GitHub" />
      <p className="muted">
        Paste a link to a repository or a folder. Nothing is saved until you confirm. A running import carries on if you open another page.{' '}
        <InfoTip topic="importing a skill" text="The skill is pinned to the exact commit you see. Only text files are downloaded; scripts are never fetched or run. An imported skill never updates by itself." />
      </p>
      <form
        className="skill-import__form"
        onSubmit={(e) => {
          e.preventDefault()
          if (url.trim()) void find(url.trim())
        }}
      >
        <label className="sr-only" htmlFor="skill-url">GitHub link to a repository or skill folder</label>
        <TextInput id="skill-url"  type="url" inputMode="url" spellCheck={false} placeholder="https://github.com/owner/repo" value={url} onChange={(e) => job.setUrl(e.target.value)} />
        <Button type="submit" variant="primary" icon="search" loading={finding} disabled={!url.trim() || working}>Find skills</Button>
      </form>
      {shownError ? <p className="field__error" role="alert">{shownError}</p> : null}
      {choices ? (
        <div className="skill-import__preview" role="region" aria-label="Skills found at that link">
          <div className="skill-import__bar">
            <div className="skill-review__meta">
              <strong>{choices.choices.length}{choices.truncated ? '+' : ''} skills found</strong>
              <Badge icon="branch">{choices.repo}</Badge>
              <span className="mono muted" title={choices.commit}>commit {choices.commit.slice(0, 12)}</span>
            </div>
            {batch ? (
              <>
                <span className="muted" role="status">Saving {Math.min(batch.done + 1, batch.total)} of {batch.total}…</span>
                <Button icon="stop" onClick={() => job.stop()}>Stop</Button>
              </>
            ) : (
              <Button variant="primary" icon="download" disabled={working || savedCount === choices.choices.length} onClick={() => void job.saveAll()}>Save all (untrusted)</Button>
            )}
          </div>
          <ul className="skill-list skill-list--bounded" aria-label="Skills to import">
            {choices.choices.map((c) => {
              const name = c.path.split('/').pop() ?? c.path
              const parent = c.path.slice(0, -name.length).replace(/\/$/, '')
              const row = rows[c.path]
              return (
                <li key={c.path} className="skill-row">
                  <div className="skill-row__main">
                    <span className="skill-row__text">
                      <span className="skill-row__name">{name}</span>
                      {parent ? <span className="skill-row__desc mono">{parent}</span> : null}
                    </span>
                  </div>
                  <span className="skill-row__badges">
                    {row?.status === 'saved' ? <Badge tone="success" icon="checkCircle">Saved</Badge> : null}
                    {row?.status === 'failed' ? <Badge tone="warning" icon="alert" title={row.error}>Failed</Badge> : null}
                    <Button size="sm" icon="eye" aria-label={`Preview skill ${name}`} loading={busy === c.url} disabled={working || row?.status === 'saving'} onClick={() => void preview(c)}>Preview</Button>
                    {row?.status === 'saved' ? null : (
                      <Button size="sm" icon="download" aria-label={`Save skill ${name}`} loading={row?.status === 'saving'} disabled={working} onClick={() => void job.saveOne(c)}>
                        {row?.status === 'failed' ? 'Retry' : 'Save'}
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
    </Card>
  )
}

export function SkillsSection() {
  const { data: settings, state, error: settingsError } = useCatalog((s) => s.settings)
  const loadSettings = useCatalog((s) => s.loadSettings)
  const { listing, loading, error, reload } = useSkillListing({})
  const [reviewing, setReviewing] = useState<SkillRef>()
  const [filter, setFilter] = useState('')
  /** The skills the pack review is going through (a pack, or everything that needs review). */
  const [pack, setPack] = useState<{ title: string; skills: SkillSummary[] }>()
  const reviewRepo = useImportJob((j) => j.reviewRepo)
  const clearReview = useImportJob((j) => j.clearReview)

  // "Review pack" on the finished import's toast lands here and opens that pack.
  useEffect(() => {
    if (!reviewRepo || !listing) return
    const found = groupPacks(listing.skills.filter((s) => s.source === 'imported')).packs.find((p) => p.repo === reviewRepo)
    if (found) setPack({ title: `Review ${found.repo}`, skills: found.skills })
    clearReview()
  }, [reviewRepo, listing, clearReview])

  if (state === 'error' && !settings) return <ErrorState title="Could not load settings" message={settingsError ?? 'Unknown error'} onRetry={() => void loadSettings()} />
  if (!settings) return <SkeletonBlock rows={5} label="Loading settings" />

  const setUserSkills = async (on: boolean): Promise<void> => {
    if (on) {
      const ok = await confirm({
        title: 'Allow your own skills?',
        message:
          'Skills in ~/.claude/skills become available to every factory. They are only inlined into a step when you pick them, and each one still needs you to trust its content. Nothing in a skill is ever run.',
        confirmLabel: 'Allow my skills'
      })
      if (!ok) return
    }
    await saveSettings({ userSkillsEnabled: on })
    reload()
  }

  const trustNow = async (skill: SkillSummary): Promise<void> => {
    const ok = await confirm({
      title: `Trust “${skill.name}”?`,
      message: `The model will follow this skill's text (sha256 ${skill.sha256.slice(0, 12)}). Nothing in it is ever run. If it changes, it needs review again. Use Review to read it first.${skill.scan?.high ? ` The content scan found ${describeCounts(skill.scan)}: read those lines before trusting.` : ''}`,
      confirmLabel: 'Trust'
    })
    if (!ok) return
    try {
      const [result] = await api.skills.trustMany([{ ref: { name: skill.name, source: skill.source }, sha256: skill.sha256 }], {})
      if (result?.error) throw new Error(result.error)
      toast.successGrouped('skill-trust', (n) => (n === 1 ? 'Skill trusted' : `${n} skills trusted`), `${skill.name} · ${skill.sha256.slice(0, 12)}`)
      reload()
    } catch (e) {
      toast.error('Could not trust the skill', errorMessage(e))
    }
  }

  const remove = async (skill: SkillSummary): Promise<void> => {
    const ok = await confirm({
      title: `Remove “${skill.name}”?`,
      message: 'The imported copy is deleted from this computer. Factories that name it will fail until it is imported again.',
      confirmLabel: 'Remove',
      danger: true
    })
    if (!ok) return
    try {
      await api.skills.removeImported(skill.name)
      toast.success('Skill removed', skill.name)
      reload()
    } catch (e) {
      toast.error('Could not remove the skill', errorMessage(e))
    }
  }

  const allImported = listing?.skills.filter((s) => s.source === 'imported') ?? []
  const allOwn = listing?.skills.filter((s) => s.source === 'user') ?? []
  const filterable = allImported.length + allOwn.length > LIST_FILTER_THRESHOLD
  const match = (list: SkillSummary[]): SkillSummary[] => (filterable ? filterByWords(list, filter, (s) => `${s.name} ${s.description}`) : list)
  const imported = match(allImported)
  const own = match(allOwn)
  const { packs, loose } = groupPacks(imported)
  const queue = reviewQueue(allImported)
  const counted = (shown: number, all: number): string => (filter.trim() && filterable ? `${shown} of ${all}` : `${all}`)

  return (
    <div className="settings-skills stack">
      <Card as="section"  aria-label="Skills">
        <CardHeader title="Skills" />
        <p className="muted">
          Skills teach the model how to do part of a step well.{' '}
          <InfoTip topic="skills" text="A skill is a folder with a SKILL.md. Steps inline its text into their system prompt. Skills are untrusted instructions: they are never executed, and a skill is only used after you trust its exact content. Project skills are looked up in .factory/skills, .claude/skills and .agents/skills." />
        </p>
        <Switch
          checked={settings.userSkillsEnabled}
          onChange={(on) => void setUserSkills(on)}
          label="Use my own skills (~/.claude/skills)"
          description="Off by default. A single factory can also opt in on its Skills tab."
        />
        <Field label="Skill budget per step (characters)" hint="Most skill text inlined into one step. Longer skills are cut, never the other way round.">
          {(id) => (
            <NumberField id={id} min={MIN_SKILL_BUDGET_CHARS} max={MAX_SKILL_BUDGET_CHARS} step={1000} value={settings.skillBudgetChars} onCommit={(skillBudgetChars) => void saveSettings({ skillBudgetChars })} />
          )}
        </Field>
      </Card>

      <Card as="section"  aria-label="Available skills">
        <CardHeader title="Available skills" />
        {error ? (
          <ErrorState compact title="Could not list skills" message={error} onRetry={reload} />
        ) : loading || !listing ? (
          <SkeletonBlock rows={3} label="Loading skills" />
        ) : (
          <>
            {filterable ? (
              <SearchInput aria-label="Filter skills" placeholder="Filter skills by name or description" value={filter} onChange={setFilter} autoComplete="off" spellCheck={false} />
            ) : null}
            <h3 className="factory-settings__title">Imported ({counted(imported.length, allImported.length)})</h3>
            {allImported.length === 0 ? (
              <EmptyState compact icon="download" title="Nothing imported" description="Import a market skill from GitHub below." />
            ) : imported.length === 0 ? (
              <p className="muted">No imported skill matches “{filter.trim()}”.</p>
            ) : (
              <div className="stack">
                {queue.length > 0 ? (
                  <div className="skill-pack__head">
                    <span className="muted" role="status">{queue.length} imported skill{queue.length === 1 ? '' : 's'} need review</span>
                    <Button size="sm" variant="primary" icon="shield" onClick={() => setPack({ title: 'Imported skills that need review', skills: queue })}>Review {queue.length} one by one</Button>
                  </div>
                ) : null}
                {packs.map((p) => (
                  <details key={p.repo} className="skill-pack" open={packs.length === 1 || undefined}>
                    <summary className="skill-pack__head">
                      <span>
                        <span className="skill-pack__title">{p.repo}</span>{' '}
                        <span className="muted mono">@ {p.commit.slice(0, 7)} · {p.skills.length} skills · {p.needsReview === 0 ? 'all trusted' : `${p.needsReview} need review`}</span>
                      </span>
                      {p.needsReview > 0 ? (
                        <Button size="sm" icon="shield" aria-label={`Review pack ${p.repo}`} onClick={(e) => { e.preventDefault(); setPack({ title: `Review ${p.repo}`, skills: p.skills }) }}>Review pack…</Button>
                      ) : null}
                    </summary>
                    <SkillTable label={`Skills from ${p.repo}`} skills={p.skills} source="imported" onReview={(s) => setReviewing({ name: s.name, source: 'imported' })} onTrust={(s) => void trustNow(s)} onRemove={(s) => void remove(s)} />
                  </details>
                ))}
                {loose.length > 0 ? (
                  <SkillTable label="Imported skills" skills={loose} source="imported" onReview={(s) => setReviewing({ name: s.name, source: 'imported' })} onTrust={(s) => void trustNow(s)} onRemove={(s) => void remove(s)} />
                ) : null}
              </div>
            )}
            <h3 className="factory-settings__title">{SKILL_SOURCE_LABEL.user} ({counted(own.length, allOwn.length)})</h3>
            {listing.userSkills === 'disabled' ? (
              <p className="muted">Your own skills are off. Turn them on above to list them here.</p>
            ) : listing.userSkills === 'missing' ? (
              <p className="muted">There is no <span className="mono">~/.claude/skills</span> folder.</p>
            ) : allOwn.length === 0 ? (
              <p className="muted">No skills found in <span className="mono">~/.claude/skills</span>.</p>
            ) : own.length === 0 ? (
              <p className="muted">None of your skills matches “{filter.trim()}”.</p>
            ) : (
              <SkillTable label="My skills" skills={own} source="user" onReview={(s) => setReviewing({ name: s.name, source: 'user' })} onTrust={(s) => void trustNow(s)} />
            )}
            {listing.problems.length > 0 ? (
              <details className="skill-problems">
                <summary>{listing.problems.length} folder{listing.problems.length === 1 ? '' : 's'} skipped</summary>
                <ul>{listing.problems.map((p) => <li key={p.location}><span className="mono">{p.location}</span> {p.message}</li>)}</ul>
              </details>
            ) : null}
            <p className="field__hint">Project skills appear in a factory's step editor once the factory has a project folder.</p>
          </>
        )}
      </Card>

      <ScannerSettings settings={settings.skillScanner} />
      <ImportPanel onSaved={reload} />
      <PackReviewDialog skills={pack?.skills} title={pack?.title ?? ''} onClose={() => setPack(undefined)} onChanged={reload} />
      <SkillReviewDialog skill={reviewing} query={{}} onClose={() => setReviewing(undefined)} onChanged={() => reload()} />
    </div>
  )
}
