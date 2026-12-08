import { useRef, useState } from 'react'
import { SKILL_SOURCE_LABEL, MAX_SKILL_BUDGET_CHARS, MIN_SKILL_BUDGET_CHARS } from '@shared/skills-helpers'
import type { SkillImportChoice, SkillImportChoices, SkillImportPreview, SkillRef, SkillSummary } from '@shared/skills'
import { api } from '@/api'
import { Badge } from '@/components/Badge'
import { Button } from '@/components/Button'
import { EmptyState, ErrorState } from '@/components/EmptyState'
import { Field, NumberField, Switch } from '@/components/Fields'
import { SearchInput } from '@/components/SearchInput'
import { SkeletonBlock } from '@/components/Skeleton'
import { saveChoice, saveChoices, summarizeOutcomes } from '@/features/skills/importChoices'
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

function SkillLine({ skill, onReview, onRemove }: { skill: SkillSummary; onReview(): void; onRemove?(): void }) {
  return (
    <li className="skill-row">
      <div className="skill-row__main">
        <span className="skill-row__text">
          <span className="skill-row__name">{skill.name}</span>
          <span className="skill-row__desc">{skill.description || 'No description.'}</span>
          {skill.origin ? <span className="skill-row__desc mono">{skill.origin.url} @ {skill.origin.commit.slice(0, 7)}</span> : <span className="skill-row__desc mono">{skill.location}</span>}
        </span>
      </div>
      <span className="skill-row__badges">
        <Badge tone={skill.trusted ? 'success' : 'warning'} icon={skill.trusted ? 'checkCircle' : 'alert'}>{skill.trusted ? 'Trusted' : 'Needs review'}</Badge>
        <Button size="sm" variant="ghost" icon="eye" aria-label={`Review skill ${skill.name}`} onClick={onReview}>Review</Button>
        {onRemove ? <Button size="sm" variant="ghost" icon="trash" aria-label={`Remove imported skill ${skill.name}`} onClick={onRemove}>Remove</Button> : null}
      </span>
    </li>
  )
}

type RowState = { status: 'saving' | 'saved' | 'failed' | 'skipped'; error?: string }

function ImportPanel({ onSaved }: { onSaved(): void }) {
  const [url, setUrl] = useState('')
  const [busy, setBusy] = useState<string>()
  const [error, setError] = useState<string>()
  /** The link held several skills: the list to pick from. It stays on screen while one of them is previewed. */
  const [choices, setChoices] = useState<SkillImportChoices>()
  /** The preview shown in the dialog, and the list row it came from (none for a link to a single skill). */
  const [dialog, setDialog] = useState<{ preview: SkillImportPreview; path?: string }>()
  const [dialogError, setDialogError] = useState<string>()
  const [rows, setRows] = useState<Record<string, RowState>>({})
  const [batch, setBatch] = useState<{ done: number; total: number }>()
  const stopRef = useRef<AbortController | undefined>(undefined)
  const working = busy !== undefined || batch !== undefined

  const setRow = (path: string, state: RowState | undefined): void =>
    setRows((current) => {
      const next = { ...current }
      if (state) next[path] = state
      else delete next[path]
      return next
    })

  const find = async (target: string): Promise<void> => {
    setBusy(target)
    setError(undefined)
    setChoices(undefined)
    setRows({})
    try {
      const result = await api.skills.previewImport(target)
      if ('choices' in result) setChoices(result)
      else {
        setDialogError(undefined)
        setDialog({ preview: result })
      }
    } catch (e) {
      setError(errorMessage(e))
    } finally {
      setBusy(undefined)
    }
  }

  const preview = async (choice: SkillImportChoice): Promise<void> => {
    setBusy(choice.url)
    setError(undefined)
    try {
      const result = await api.skills.previewImport(choice.url)
      if ('choices' in result) setError('That folder holds several skills. Open it on its own to import them.')
      else {
        setDialogError(undefined)
        setDialog({ preview: result, path: choice.path })
      }
    } catch (e) {
      setError(errorMessage(e))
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
      if (dialog?.path) setRow(dialog.path, { status: 'saved' })
      else setUrl('')
      setDialog(undefined)
      onSaved()
    } catch (e) {
      setDialogError(errorMessage(e))
    } finally {
      setBusy(undefined)
    }
  }

  const saveOne = async (choice: SkillImportChoice): Promise<void> => {
    setRow(choice.path, { status: 'saving' })
    const outcome = await saveChoice(api.skills, choice, {
      confirmReplace: (p) =>
        confirm({
          title: `Replace “${p.name}”?`,
          message: `An imported skill named “${p.name}” already exists (commit ${p.replaces?.commit.slice(0, 7) ?? ''}). Saving replaces it and resets its trust.`,
          confirmLabel: 'Replace',
          danger: true
        })
    })
    if (outcome.status === 'saved') {
      setRow(choice.path, { status: 'saved' })
      toast.success('Skill imported', `${outcome.name} · review it, then trust it to use it`)
      onSaved()
    } else if (outcome.status === 'skipped') setRow(choice.path, undefined)
    else setRow(choice.path, { status: 'failed', error: outcome.error })
  }

  const saveAll = async (): Promise<void> => {
    if (!choices) return
    const saved = new Set(Object.entries(rows).filter(([, r]) => r.status === 'saved').map(([path]) => path))
    const count = choices.choices.length - saved.size
    if (count === 0) return
    const ok = await confirm({
      title: `Save ${count} skill${count === 1 ? '' : 's'}?`,
      message: `From ${choices.repo} at commit ${choices.commit.slice(0, 7)}. They are saved untrusted: review and trust each one before a step can use it. An imported skill with the same name is replaced and loses its trust.`,
      confirmLabel: `Save ${count}`
    })
    if (!ok) return
    const stop = new AbortController()
    stopRef.current = stop
    setBatch({ done: 0, total: count })
    const outcomes = await saveChoices(api.skills, choices.choices, {
      signal: stop.signal,
      skip: saved,
      onProgress: (path, outcome, done, total) => {
        setBatch({ done, total })
        if (outcome === 'saving') setRow(path, { status: 'saving' })
        else setRow(path, outcome.status === 'saved' ? { status: 'saved' } : outcome.status === 'failed' ? { status: 'failed', error: outcome.error } : undefined)
      }
    })
    stopRef.current = undefined
    setBatch(undefined)
    const summary = summarizeOutcomes(outcomes.values())
    const failed = [...outcomes.values()].some((o) => o.status === 'failed')
    if (failed) toast.warning(stop.signal.aborted ? 'Stopped' : 'Some skills could not be imported', summary)
    else toast.success(stop.signal.aborted ? 'Stopped' : 'Skills imported', `${summary} · review each one, then trust it to use it`)
    if (outcomes.size > 0) onSaved()
  }

  const savedCount = Object.values(rows).filter((r) => r.status === 'saved').length

  return (
    <section className="card" aria-labelledby="skill-import-heading">
      <h2 id="skill-import-heading" className="design__heading">Import a skill from GitHub</h2>
      <p className="muted">
        Paste a link to a repository or a folder. Nothing is saved until you confirm.{' '}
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
        <input id="skill-url" className="input" type="url" inputMode="url" spellCheck={false} placeholder="https://github.com/owner/repo" value={url} onChange={(e) => setUrl(e.target.value)} />
        <Button type="submit" variant="primary" icon="search" loading={busy === url.trim()} disabled={!url.trim() || working}>Find skills</Button>
      </form>
      {error ? <p className="field__error" role="alert">{error}</p> : null}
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
                <Button icon="stop" onClick={() => stopRef.current?.abort()}>Stop</Button>
              </>
            ) : (
              <Button variant="primary" icon="download" disabled={working || savedCount === choices.choices.length} onClick={() => void saveAll()}>Save all (untrusted)</Button>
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
                      <Button size="sm" variant="primary" icon="download" aria-label={`Save skill ${name}`} loading={row?.status === 'saving'} disabled={working} onClick={() => void saveOne(c)}>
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
    </section>
  )
}

export function SkillsSection() {
  const { data: settings, state, error: settingsError } = useCatalog((s) => s.settings)
  const loadSettings = useCatalog((s) => s.loadSettings)
  const { listing, loading, error, reload } = useSkillListing({})
  const [reviewing, setReviewing] = useState<SkillRef>()
  const [filter, setFilter] = useState('')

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
  const counted = (shown: number, all: number): string => (filter.trim() && filterable ? `${shown} of ${all}` : `${all}`)

  return (
    <div className="settings-skills stack">
      <section className="card" aria-labelledby="skills-intro-heading">
        <h2 id="skills-intro-heading" className="design__heading">Skills</h2>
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
      </section>

      <section className="card" aria-labelledby="skills-installed-heading">
        <h2 id="skills-installed-heading" className="design__heading">Available skills</h2>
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
              <ul className="skill-list skill-list--bounded" aria-label="Imported skills">
                {imported.map((s) => <SkillLine key={s.name} skill={s} onReview={() => setReviewing({ name: s.name, source: 'imported' })} onRemove={() => void remove(s)} />)}
              </ul>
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
              <ul className="skill-list skill-list--bounded" aria-label="My skills">
                {own.map((s) => <SkillLine key={s.name} skill={s} onReview={() => setReviewing({ name: s.name, source: 'user' })} />)}
              </ul>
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
      </section>

      <ImportPanel onSaved={reload} />
      <SkillReviewDialog skill={reviewing} query={{}} onClose={() => setReviewing(undefined)} onChanged={() => reload()} />
    </div>
  )
}
