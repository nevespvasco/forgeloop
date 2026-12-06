import { useState } from 'react'
import { SKILL_SOURCE_LABEL, MAX_SKILL_BUDGET_CHARS, MIN_SKILL_BUDGET_CHARS } from '@shared/skills-helpers'
import type { SkillImportChoices, SkillImportPreview, SkillRef, SkillSummary } from '@shared/skills'
import { api } from '@/api'
import { Badge } from '@/components/Badge'
import { Button } from '@/components/Button'
import { EmptyState, ErrorState } from '@/components/EmptyState'
import { Field, NumberField, Switch } from '@/components/Fields'
import { Icon } from '@/components/Icon'
import { SearchInput } from '@/components/SearchInput'
import { SkeletonBlock } from '@/components/Skeleton'
import { SkillReviewDialog } from '@/features/skills/SkillReviewDialog'
import { useSkillListing } from '@/features/skills/useSkillListing'
import { errorMessage } from '@/lib/errors'
import { formatBytes } from '@/lib/format'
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

function ImportPanel({ onSaved }: { onSaved(): void }) {
  const [url, setUrl] = useState('')
  const [busy, setBusy] = useState<string>()
  const [error, setError] = useState<string>()
  const [preview, setPreview] = useState<SkillImportPreview>()
  /** The link held several skills: the list to pick from, kept while one of them is previewed. */
  const [choices, setChoices] = useState<SkillImportChoices>()

  const fetchPreview = async (target: string, fromList: boolean): Promise<void> => {
    setBusy(target)
    setError(undefined)
    setPreview(undefined)
    if (!fromList) setChoices(undefined)
    try {
      const result = await api.skills.previewImport(target)
      if ('choices' in result) setChoices(result)
      else setPreview(result)
    } catch (e) {
      setError(errorMessage(e))
    } finally {
      setBusy(undefined)
    }
  }
  const save = async (): Promise<void> => {
    if (!preview) return
    setBusy('save')
    try {
      const saved = await api.skills.commitImport(preview.token)
      toast.success('Skill imported', `${saved.name} · review it, then trust it to use it`)
      setPreview(undefined)
      if (!choices) setUrl('')
      onSaved()
    } catch (e) {
      setError(errorMessage(e))
    } finally {
      setBusy(undefined)
    }
  }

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
          if (url.trim()) void fetchPreview(url.trim(), false)
        }}
      >
        <label className="sr-only" htmlFor="skill-url">GitHub link to a repository or skill folder</label>
        <input id="skill-url" className="input" type="url" inputMode="url" spellCheck={false} placeholder="https://github.com/owner/repo" value={url} onChange={(e) => setUrl(e.target.value)} />
        <Button type="submit" variant="primary" icon="search" loading={busy === url.trim()} disabled={!url.trim() || busy !== undefined}>Find skills</Button>
      </form>
      {error ? <p className="field__error" role="alert">{error}</p> : null}
      {choices && !preview ? (
        <div className="skill-import__preview" role="region" aria-label="Skills found at that link">
          <div className="skill-review__meta">
            <strong>{choices.choices.length}{choices.truncated ? '+' : ''} skills found</strong>
            <Badge icon="branch">{choices.repo}</Badge>
            <span className="mono muted" title={choices.commit}>commit {choices.commit.slice(0, 12)}</span>
          </div>
          <ul className="skill-list" aria-label="Skills to import">
            {choices.choices.map((c) => {
              const name = c.path.split('/').pop() ?? c.path
              const parent = c.path.slice(0, -name.length).replace(/\/$/, '')
              return (
                <li key={c.path} className="skill-row">
                  <div className="skill-row__main">
                    <span className="skill-row__text">
                      <span className="skill-row__name">{name}</span>
                      {parent ? <span className="skill-row__desc mono">{parent}</span> : null}
                    </span>
                  </div>
                  <Button size="sm" icon="eye" aria-label={`Preview skill ${name}`} loading={busy === c.url} disabled={busy !== undefined} onClick={() => void fetchPreview(c.url, true)}>Preview</Button>
                </li>
              )
            })}
          </ul>
          {choices.truncated ? <p className="field__hint">Only the first {choices.choices.length} are listed. Paste a link to a deeper folder to see the rest.</p> : null}
        </div>
      ) : null}
      {preview ? (
        <div className="skill-import__preview" role="region" aria-label={`Preview of ${preview.name}`}>
          <div className="skill-review__meta">
            <strong>{preview.name}</strong>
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
          <ul className="skill-files" aria-label="Files in the skill">
            {preview.files.map((f) => (
              <li key={f.path} className={f.loaded ? undefined : 'muted'}>
                <Icon name={f.loaded ? 'file' : 'ban'} size={13} /> <span className="mono">{f.path}</span>{' '}
                <span className="muted">{f.loaded ? formatBytes(f.bytes) : f.note}</span>
              </li>
            ))}
          </ul>
          <details>
            <summary>Read SKILL.md before saving</summary>
            <pre className="skill-review__body" tabIndex={0} aria-label="Contents of SKILL.md">{preview.body}</pre>
          </details>
          <div className="skill-review__actions">
            <Button onClick={() => setPreview(undefined)}>{choices ? 'Back to the list' : 'Discard'}</Button>
            <Button variant="primary" icon="download" loading={busy === 'save'} disabled={busy !== undefined} onClick={() => void save()}>Save (untrusted)</Button>
          </div>
        </div>
      ) : null}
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
