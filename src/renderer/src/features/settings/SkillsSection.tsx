import { useEffect, useState } from 'react'
import { SearchField } from 'aifactory-ui'
import type { Settings } from '@shared/domain'
import { MAX_SKILL_BUDGET_CHARS, MIN_SKILL_BUDGET_CHARS } from '@shared/skills-helpers'
import { describeCounts } from '@shared/skill-scan'
import type { SkillListing, SkillRef, SkillSummary } from '@shared/skills'
import { api } from '@/api'
import { Badge } from '@/components/Badge'
import { Button, IconButton } from '@/components/Button'
import { EmptyState, ErrorState } from '@/components/EmptyState'
import { Field, NumberField, Switch } from '@/components/Fields'
import { Icon } from '@/components/Icon'
import { MoreOptions } from '@/components/MoreOptions'
import { Row, Rows, RowsHeading } from '@/components/Rows'
import { SkeletonBlock } from '@/components/Skeleton'
import { SplitView } from '@/components/SplitView'
import { useImportJob } from '@/features/skills/importJob'
import { PackReviewDialog } from '@/features/skills/PackReviewDialog'
import { groupPacks, repoOf, reviewQueue } from '@/features/skills/packs'
import { ScannerSettings } from '@/features/skills/ScannerSettings'
import { ScanBadge } from '@/features/skills/SkillFindings'
import { SkillReviewDialog } from '@/features/skills/SkillReviewDialog'
import { useSkillListing } from '@/features/skills/useSkillListing'
import { errorMessage } from '@/lib/errors'
import { formatCount, pluralize } from '@/lib/format'
import { filterByWords, LIST_FILTER_THRESHOLD } from '@/lib/listFilter'
import { confirm } from '@/state/confirm'
import { saveSettings } from '@/state/theme'
import { toast } from '@/state/toasts'
import { SettingsGate } from './SettingsGate'
import { SKILL_URL_ID, SkillImportBlock } from './SkillImportBlock'
import '@/features/skills/skills.css'

export function SkillsSection() {
  return <SettingsGate>{(settings) => <Skills settings={settings} />}</SettingsGate>
}

/** Trust is given only in the review, where the text can be read: a row never offers it on its own. */
function SkillRows({ label, skills, onReview, onRemove }: { label: string; skills: readonly SkillSummary[]; onReview(skill: SkillRef): void; onRemove?(skill: SkillSummary): void }) {
  return (
    <Rows label={label}>
      {skills.map((skill) => {
        // An imported one is under its repository and commit already; the review has the full address.
        const from = repoOf(skill) ? '' : ` · ${skill.origin ? `${skill.origin.url} @ ${skill.origin.commit.slice(0, 7)}` : skill.location}`
        return (
          <Row
            key={`${skill.source}:${skill.name}`}
            icon={<Icon name="bookmark" size={16} />}
            title={skill.name}
            sub={`${skill.description || 'No description.'}${from}`}
            label={`Review skill ${skill.name}. ${skill.trusted ? 'Trusted' : ['Needs review', describeCounts(skill.scan)].filter(Boolean).join(', ')}`}
            end={
              skill.trusted ? 'Trusted' : (
                <>
                  <ScanBadge scan={skill.scan} />
                  <Badge tone="warning">Needs review</Badge>
                </>
              )
            }
            actions={onRemove ? <IconButton icon="trash" size="sm" label={`Remove imported skill ${skill.name}`} onClick={() => onRemove(skill)} /> : undefined}
            onSelect={() => onReview({ name: skill.name, source: skill.source })}
          />
        )
      })}
    </Rows>
  )
}

function Skills({ settings }: { settings: Settings }) {
  const { listing, loading, error, reload } = useSkillListing({})
  const [reviewing, setReviewing] = useState<SkillRef>()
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
          'Skills in ~/.claude/skills become available to every factory. They are only added to a step when you pick them, and each one still needs you to trust its content. Nothing in a skill is ever run.',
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

  const { skillScanner, skillBudgetChars } = settings
  return (
    <>
      <SplitView
        name="settings-skills"
        detailLabel="Adding and reading skills"
        initial={42}
        detail={
          <div className="pane__scroll">
            <div className="pane__body settings-form">
              <SkillImportBlock onSaved={reload} />
              <section className="pane-section settings-part">
                <h2>Your own skills</h2>
                <Switch checked={settings.userSkillsEnabled} onChange={(on) => void setUserSkills(on)} label="Use my own skills" description={<>From <code>~/.claude/skills</code>, in every factory. One factory can also turn this on for itself.</>} />
                <p className="field__hint">Skills inside a project (<code>.factory/skills</code>, <code>.claude/skills</code>, <code>.agents/skills</code>) are listed in that project’s factories.</p>
              </section>
              <section className="pane-section settings-part">
                <h2>Reading and checking skills</h2>
                <Field label="Most skill text per step (characters)" hint={`About ${formatCount(Math.round(skillBudgetChars / 4))} tokens. What does not fit is cut.`}>
                  {(id) => <NumberField id={id} min={MIN_SKILL_BUDGET_CHARS} max={MAX_SKILL_BUDGET_CHARS} step={1000} value={skillBudgetChars} onCommit={(chars) => void saveSettings({ skillBudgetChars: chars })} />}
                </Field>
                <MoreOptions label="Deep scan with an installed scanner" changed={[skillScanner.enabled ? 'On' : 'Off', skillScanner.enabled && skillScanner.cloud && 'also uses the cloud']}>
                  <ScannerSettings settings={skillScanner} />
                </MoreOptions>
              </section>
            </div>
          </div>
        }
      >
        <div className="pane__scroll">
          <p className="settings-note">Instructions the model follows in a step. Nothing in a skill is ever run, and none is used without your approval until you trust it.</p>
          {error ? (
            <ErrorState compact title="Could not list skills" message={error} onRetry={reload} />
          ) : !listing ? (
            loading ? <div className="pane__body"><SkeletonBlock rows={3} label="Loading skills" /></div> : null
          ) : (
            <SkillLists listing={listing} onReview={setReviewing} onReviewPack={setPack} onRemove={(s) => void remove(s)} />
          )}
        </div>
      </SplitView>
      <PackReviewDialog skills={pack?.skills} title={pack?.title ?? ''} onClose={() => setPack(undefined)} onChanged={reload} />
      <SkillReviewDialog skill={reviewing} query={{}} onClose={() => setReviewing(undefined)} onChanged={() => reload()} />
    </>
  )
}

interface ListsProps {
  listing: SkillListing
  onReview(skill: SkillRef): void
  onReviewPack(pack: { title: string; skills: SkillSummary[] }): void
  onRemove(skill: SkillSummary): void
}

function SkillLists({ listing, onReview, onReviewPack, onRemove }: ListsProps) {
  const [filter, setFilter] = useState('')
  const allImported = listing.skills.filter((s) => s.source === 'imported')
  const allOwn = listing.skills.filter((s) => s.source === 'user')
  const filterable = allImported.length + allOwn.length > LIST_FILTER_THRESHOLD
  const match = (list: SkillSummary[]): SkillSummary[] => (filterable ? filterByWords(list, filter, (s) => `${s.name} ${s.description}`) : list)
  const imported = match(allImported)
  const own = match(allOwn)
  const { packs, loose } = groupPacks(imported)
  const queue = reviewQueue(allImported)
  return (
    <>
      {filterable ? <SearchField aria-label="Filter skills" placeholder="Filter skills by name or description" value={filter} onValueChange={setFilter} autoComplete="off" spellCheck={false} wrapperClassName="settings-filter" /> : null}
      <section aria-label="Imported skills">
        <RowsHeading count={allImported.length} end={queue.length > 0 ? <Button size="sm" icon="shield" onClick={() => onReviewPack({ title: 'Imported skills that need review', skills: queue })}>Review one by one</Button> : undefined}>Imported skills</RowsHeading>
        {queue.length > 0 ? <p className="settings-note">{pluralize(queue.length, 'skill')} to review before {queue.length === 1 ? 'it' : 'they'} can be used freely.</p> : null}
        {allImported.length === 0 ? (
          <EmptyState compact icon="download" title="Nothing imported yet" description="Paste a GitHub link to find skills.">
            <Button size="sm" onClick={() => document.getElementById(SKILL_URL_ID)?.focus()}>Paste a link</Button>
          </EmptyState>
        ) : imported.length === 0 ? (
          <p className="settings-note">No imported skill matches “{filter.trim()}”.</p>
        ) : (
          <>
            {packs.map((p) => (
              <section key={p.repo} aria-label={`Skills from ${p.repo}`}>
                <div className="settings-line settings-note">
                  <span className="settings-line__grow"><strong>{p.repo}</strong> {pluralize(p.skills.length, 'skill')} · {p.needsReview === 0 ? 'all trusted' : `${p.needsReview} to review`} · commit <span className="mono">{p.commit.slice(0, 7)}</span></span>
                  {p.needsReview > 0 ? <Button size="sm" aria-label={`Review pack ${p.repo}`} onClick={() => onReviewPack({ title: `Review ${p.repo}`, skills: p.skills })}>Review pack</Button> : null}
                </div>
                <SkillRows label={`Skills from ${p.repo}`} skills={p.skills} onReview={onReview} onRemove={onRemove} />
              </section>
            ))}
            {loose.length > 0 ? <SkillRows label="Imported skills" skills={loose} onReview={onReview} onRemove={onRemove} /> : null}
          </>
        )}
      </section>

      <section aria-label="My skills">
        <RowsHeading {...(allOwn.length > 0 ? { count: allOwn.length } : {})}>My skills</RowsHeading>
        {listing.userSkills === 'disabled' ? (
          <p className="settings-note">Off. Turn on “Use my own skills” to list them.</p>
        ) : listing.userSkills === 'missing' ? (
          <p className="settings-note">There is no <code>~/.claude/skills</code> folder on this computer.</p>
        ) : allOwn.length === 0 ? (
          <p className="settings-note">No skills found in <code>~/.claude/skills</code>.</p>
        ) : own.length === 0 ? (
          <p className="settings-note">None of your skills matches “{filter.trim()}”.</p>
        ) : (
          <SkillRows label="My skills" skills={own} onReview={onReview} />
        )}
        {listing.problems.length > 0 ? (
          <div className="settings-note">
            <MoreOptions label={`${pluralize(listing.problems.length, 'folder')} skipped`}>
              <ul className="skill-problems">{listing.problems.map((p) => <li key={p.location}><span className="mono">{p.location}</span> {p.message}</li>)}</ul>
            </MoreOptions>
          </div>
        ) : null}
      </section>
    </>
  )
}
