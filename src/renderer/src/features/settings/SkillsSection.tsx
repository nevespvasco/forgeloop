import { useEffect, useRef, useState } from 'react'
import { describeCounts } from '@shared/skill-scan'
import { SKILL_SOURCE_LABEL, MAX_SKILL_BUDGET_CHARS, MIN_SKILL_BUDGET_CHARS } from '@shared/skills-helpers'
import type { Settings } from '@shared/domain'
import type { SkillImportChoice, SkillImportPreview, SkillRef, SkillSummary } from '@shared/skills'
import { api } from '@/api'
import { Badge } from '@/components/Badge'
import { Sha } from '@/components/Bits'
import { Button } from '@/components/Button'
import { Card, CardHeader } from '@/components/Card'
import { Disclosure } from '@/components/Disclosure'
import { EmptyState, ErrorState } from '@/components/EmptyState'
import { Field, NumberField, Switch } from '@/components/Fields'
import { ListRow } from '@/components/ListRow'
import { MetaRow } from '@/components/MetaRow'
import { Meter } from '@/components/Meter'
import { SearchInput } from '@/components/SearchInput'
import { SectionHeading } from '@/components/SectionHeading'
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
import { pluralize } from '@/lib/format'
import { filterByWords, LIST_FILTER_THRESHOLD } from '@/lib/listFilter'
import { confirm } from '@/state/confirm'
import { saveSettings } from '@/state/theme'
import { toast } from '@/state/toasts'
import '@/features/skills/skills.css'
import { Callout } from './Callout'
import { SettingsGate } from './SettingsGate'

function SkillLine({ skill, onReview, onTrust, onRemove }: { skill: SkillSummary; onReview(): void; onTrust?(): void; onRemove?(): void }) {
  return (
    <ListRow
      title={skill.name}
      meta={
        <span className="skills-row__meta">
          <span className="muted">{skill.description || 'No description.'}</span>
          <MetaRow mono items={[skill.origin ? <>{skill.origin.url} @ <Sha value={skill.origin.commit} /></> : skill.location]} />
        </span>
      }
      trailing={
        <>
          <Badge tone={skill.trusted ? 'success' : 'warning'} icon={skill.trusted ? 'checkCircle' : 'alert'}>{skill.trusted ? 'Trusted' : 'Needs review'}</Badge>
          {skill.trusted ? null : <ScanBadge scan={skill.scan} />}
          {onRemove ? <Button size="sm" variant="danger" icon="trash" aria-label={`Remove imported skill ${skill.name}`} onClick={onRemove}>Remove</Button> : null}
          <Button size="sm" variant="ghost" icon="eye" aria-label={`Review skill ${skill.name}`} onClick={onReview}>Review</Button>
          {!skill.trusted && onTrust ? <Button size="sm" icon="shield" aria-label={`Trust skill ${skill.name}`} onClick={onTrust}>Trust</Button> : null}
        </>
      }
    />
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
    <Card aria-labelledby="skill-import-heading">
      <CardHeader
        id="skill-import-heading"
        title="Import a skill from GitHub"
        topic="importing a skill"
        tip="Paste a link to a repository or a folder. Nothing is saved until you confirm. A running import carries on if you open another page. The skill is pinned to the exact commit you see. Only text files are downloaded; scripts are never fetched or run. An imported skill never updates by itself."
      />
      <form
        className="skills-import__form"
        onSubmit={(e) => {
          e.preventDefault()
          if (url.trim()) void find(url.trim())
        }}
      >
        <label className="sr-only" htmlFor="skill-url">GitHub link to a repository or skill folder</label>
        <input id="skill-url" className="input" type="url" inputMode="url" spellCheck={false} placeholder="https://github.com/owner/repo" value={url} onChange={(e) => job.setUrl(e.target.value)} />
        <Button type="submit" variant="primary" icon="search" loading={finding} disabled={!url.trim() || working}>Find skills</Button>
      </form>
      {shownError ? <Callout tone="error" role="alert">{shownError}</Callout> : null}
      {choices ? (
        <Card as="div" tone="sunken" className="skills-import__preview" role="region" aria-label="Skills found at that link">
          <div className="skills-import__bar">
            <MetaRow
              tone="muted"
              items={[
                <strong key="count">{choices.choices.length}{choices.truncated ? '+' : ''} skills found</strong>,
                <Badge key="repo" icon="branch">{choices.repo}</Badge>,
                <span key="commit" className="mono">commit <Sha value={choices.commit} /></span>
              ]}
            />
            {batch ? (
              <>
                <span className="skills-import__progress">
                  <span className="muted" role="status">Saving {Math.min(batch.done + 1, batch.total)} of {batch.total}…</span>
                  <Meter label="Skills saved" ratio={batch.total > 0 ? batch.done / batch.total : 0} level="neutral" size="sm" valueText={`${batch.done} of ${batch.total} saved`} />
                </span>
                <Button icon="stop" onClick={() => job.stop()}>Stop</Button>
              </>
            ) : (
              <Button variant="primary" icon="download" disabled={working || savedCount === choices.choices.length} onClick={() => void job.saveAll()}>Save all (untrusted)</Button>
            )}
          </div>
          <ul className="skills-list skills-list--bounded" aria-label="Skills to import">
            {choices.choices.map((c) => {
              const name = c.path.split('/').pop() ?? c.path
              const parent = c.path.slice(0, -name.length).replace(/\/$/, '')
              const row = rows[c.path]
              return (
                <ListRow
                  key={c.path}
                  title={name}
                  meta={parent ? <MetaRow mono items={[parent]} /> : undefined}
                  trailing={
                    <>
                      {row?.status === 'saved' ? <Badge tone="success" icon="checkCircle">Saved</Badge> : null}
                      {row?.status === 'failed' ? <Badge tone="warning" icon="alert" title={row.error}>Failed</Badge> : null}
                      <Button size="sm" icon="eye" aria-label={`Preview skill ${name}`} loading={busy === c.url} disabled={working || row?.status === 'saving'} onClick={() => void preview(c)}>Preview</Button>
                      {row?.status === 'saved' ? null : (
                        <Button size="sm" icon="download" aria-label={`Save skill ${name}`} loading={row?.status === 'saving'} disabled={working} onClick={() => void job.saveOne(c)}>
                          {row?.status === 'failed' ? 'Retry' : 'Save'}
                        </Button>
                      )}
                    </>
                  }
                />
              )
            })}
          </ul>
          {choices.truncated ? <p className="field__hint">Only the first {choices.choices.length} are listed. Paste a link to a deeper folder to see the rest.</p> : null}
        </Card>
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
  return <SettingsGate>{(settings) => <SkillsPanel settings={settings} />}</SettingsGate>
}

function SkillsPanel({ settings }: { settings: Settings }) {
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
  /** "3 of 5" while a filter narrows the list, the plain number otherwise. */
  const counted = (shown: number, all: number): number | string => (filter.trim() && filterable ? `${shown} of ${all}` : all)

  return (
    <>
      <Card aria-labelledby="skills-intro-heading">
        <CardHeader
          id="skills-intro-heading"
          title="Skills"
          topic="skills"
          tip="Skills teach the model how to do part of a step well. A skill is a folder with a SKILL.md. Steps inline its text into their system prompt. Skills are untrusted instructions: they are never executed, and a skill is only used after you trust its exact content. Project skills are looked up in .factory/skills, .claude/skills and .agents/skills."
        />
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

      <Card aria-labelledby="skills-installed-heading">
        <CardHeader id="skills-installed-heading" title="Available skills" />
        {error ? (
          <ErrorState compact title="Could not list skills" message={error} onRetry={reload} />
        ) : loading || !listing ? (
          <SkeletonBlock rows={3} label="Loading skills" />
        ) : (
          <>
            {filterable ? (
              <SearchInput aria-label="Filter skills" placeholder="Filter skills by name or description" value={filter} onChange={setFilter} autoComplete="off" spellCheck={false} />
            ) : null}
            <SectionHeading as="h3" size="sub" count={counted(imported.length, allImported.length)}>Imported</SectionHeading>
            {allImported.length === 0 ? (
              <EmptyState compact icon="download" title="Nothing imported" description="Import a market skill from GitHub below." />
            ) : imported.length === 0 ? (
              <EmptyState inline title={`No imported skill matches “${filter.trim()}”.`} />
            ) : (
              <div className="stack">
                {queue.length > 0 ? (
                  <div className="skills-pack__head">
                    <span className="muted" role="status">{pluralize(queue.length, 'imported skill')} {queue.length === 1 ? 'needs' : 'need'} review</span>
                    <Button size="sm" variant="primary" icon="shield" onClick={() => setPack({ title: 'Imported skills that need review', skills: queue })}>Review {queue.length} one by one</Button>
                  </div>
                ) : null}
                {packs.map((p) => (
                  <div key={p.repo} className="skills-pack">
                    <Disclosure
                      variant="row"
                      defaultOpen={packs.length === 1}
                      label={
                        <span className="skills-pack__label">
                          <strong>{p.repo}</strong>
                          <MetaRow tone="muted" mono items={[<>@ <Sha value={p.commit} /></>, pluralize(p.skills.length, 'skill'), p.needsReview === 0 ? 'all trusted' : `${p.needsReview} need review`]} />
                        </span>
                      }
                    >
                      <ul className="skills-list skills-list--bounded" aria-label={`Skills from ${p.repo}`}>
                        {p.skills.map((s) => <SkillLine key={s.name} skill={s} onReview={() => setReviewing({ name: s.name, source: 'imported' })} onTrust={() => void trustNow(s)} onRemove={() => void remove(s)} />)}
                      </ul>
                    </Disclosure>
                    {/* KIT GAP: a Disclosure cannot hold a button beside its toggle (a button inside the toggle would nest), so this sits over its end. */}
                    {p.needsReview > 0 ? (
                      <span className="skills-pack__action">
                        <Button size="sm" icon="shield" aria-label={`Review pack ${p.repo}`} onClick={() => setPack({ title: `Review ${p.repo}`, skills: p.skills })}>Review pack…</Button>
                      </span>
                    ) : null}
                  </div>
                ))}
                {loose.length > 0 ? (
                  <ul className="skills-list skills-list--bounded" aria-label="Imported skills">
                    {loose.map((s) => <SkillLine key={s.name} skill={s} onReview={() => setReviewing({ name: s.name, source: 'imported' })} onTrust={() => void trustNow(s)} onRemove={() => void remove(s)} />)}
                  </ul>
                ) : null}
              </div>
            )}
            <SectionHeading as="h3" size="sub" count={counted(own.length, allOwn.length)}>{SKILL_SOURCE_LABEL.user}</SectionHeading>
            {listing.userSkills === 'disabled' ? (
              <EmptyState inline title="Your own skills are off. Turn them on above to list them here." />
            ) : listing.userSkills === 'missing' ? (
              <EmptyState inline title="There is no ~/.claude/skills folder." />
            ) : allOwn.length === 0 ? (
              <EmptyState inline title="No skills found in ~/.claude/skills." />
            ) : own.length === 0 ? (
              <EmptyState inline title={`None of your skills matches “${filter.trim()}”.`} />
            ) : (
              <ul className="skills-list skills-list--bounded" aria-label="My skills">
                {own.map((s) => <SkillLine key={s.name} skill={s} onReview={() => setReviewing({ name: s.name, source: 'user' })} onTrust={() => void trustNow(s)} />)}
              </ul>
            )}
            {listing.problems.length > 0 ? (
              <Disclosure label={`${pluralize(listing.problems.length, 'folder')} skipped`}>
                <ul className="skills-problems">{listing.problems.map((p) => <li key={p.location}><span className="mono">{p.location}</span> {p.message}</li>)}</ul>
              </Disclosure>
            ) : null}
            <p className="field__hint">Project skills appear in a factory's step editor once the factory has a project folder.</p>
          </>
        )}
      </Card>

      <ScannerSettings settings={settings.skillScanner} />
      <ImportPanel onSaved={reload} />
      <PackReviewDialog skills={pack?.skills} title={pack?.title ?? ''} onClose={() => setPack(undefined)} onChanged={reload} />
      <SkillReviewDialog skill={reviewing} query={{}} onClose={() => setReviewing(undefined)} onChanged={() => reload()} />
    </>
  )
}
