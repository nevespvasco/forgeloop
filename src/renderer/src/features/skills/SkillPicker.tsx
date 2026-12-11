import { useId, useMemo, useState } from 'react'
import type { StepKind } from '@shared/domain'
import { SKILL_SOURCE_LABEL, STEP_KIND_KEYWORDS, suggestSkills } from '@shared/skills-helpers'
import type { SkillRef, SkillSummary } from '@shared/skills'
import { Badge } from '@/components/Badge'
import { Button } from '@/components/Button'
import { Checkbox } from '@/components/Checkbox'
import { Disclosure } from '@/components/Disclosure'
import { EmptyState, ErrorState } from '@/components/EmptyState'
import { FilterList } from '@/components/FilterList'
import { Segmented } from '@/components/Fields'
import { Icon } from '@/components/Icon'
import { ListRow } from '@/components/ListRow'
import { MetaRow } from '@/components/MetaRow'
import { SkeletonBlock } from '@/components/Skeleton'
import { pluralize } from '@/lib/format'
import { navigate } from '@/lib/router'
import { SkillReviewDialog } from './SkillReviewDialog'
import { TrustBadge } from './TrustBadge'
import { useSkillListing } from './useSkillListing'
import './skills.css'

interface Props {
  /** `undefined` = not set (a step then inherits the factory's skills). */
  value: string[] | undefined
  onChange(value: string[] | undefined): void
  /** Step pickers pass this so "factory default" is a choice; the factory picker leaves it out. */
  inheritFrom?: string[]
  kind?: StepKind
  projectPath?: string
  allowUserSkills?: boolean
  label?: string
}

/** Pick the skills a step (or a factory) uses. Suggestions are marked, never selected for you. */
export function SkillPicker({ value, onChange, inheritFrom, kind, projectPath, allowUserSkills, label = 'Skills' }: Props) {
  const { listing, loading, error, reload } = useSkillListing({ projectPath, allowUserSkills })
  const [reviewing, setReviewing] = useState<SkillRef>()
  const groupId = useId()
  const inherits = inheritFrom !== undefined && value === undefined
  const chosen = value ?? []

  const usable = useMemo(() => (listing?.skills ?? []).filter((s) => !s.shadowedBy), [listing])
  const suggested = useMemo(
    () => new Set(kind ? suggestSkills(usable, STEP_KIND_KEYWORDS[kind] ?? []).map((s) => s.name) : []),
    [usable, kind]
  )
  // Ticked skills come first (the list does that), then the suggested ones, then the rest in their own order.
  const ordered = useMemo(() => [...usable.filter((s) => suggested.has(s.name)), ...usable.filter((s) => !suggested.has(s.name))], [usable, suggested])
  const missing = chosen.filter((name) => listing && !usable.some((s) => s.name === name))

  const toggle = (name: string, on: boolean): void => {
    const next = on ? [...chosen, name] : chosen.filter((n) => n !== name)
    onChange(next)
  }

  const row = (skill: SkillSummary) => (
    <div className="skill-row">
      <Checkbox
        className="skill-row__check"
        checked={chosen.includes(skill.name)}
        onChange={(on) => toggle(skill.name, on)}
        label={skill.name}
        description={skill.description || 'No description.'}
        trailing={
          <span className="skill-row__badges">
            {suggested.has(skill.name) ? <Badge tone="info" icon="sparkles">Suggested</Badge> : null}
            <Badge>{SKILL_SOURCE_LABEL[skill.source]}</Badge>
            <TrustBadge trusted={skill.trusted} />
            <Button size="sm" variant="ghost" icon="eye" aria-label={`Review skill ${skill.name}`} onClick={() => setReviewing({ name: skill.name, source: skill.source })}>Review</Button>
          </span>
        }
      />
    </div>
  )

  return (
    <fieldset className="skill-picker" aria-labelledby={`${groupId}-legend`}>
      <legend id={`${groupId}-legend`} className="field__label">{label}</legend>
      {inheritFrom !== undefined ? (
        <Segmented
          label={`${label} source`}
          size="sm"
          value={inherits ? 'inherit' : 'own'}
          options={[{ value: 'inherit', label: 'Factory default' }, { value: 'own', label: 'Choose for this step' }]}
          onChange={(mode) => onChange(mode === 'inherit' ? undefined : [...inheritFrom])}
        />
      ) : null}
      {inherits ? (
        <MetaRow tone="muted" items={[inheritFrom && inheritFrom.length > 0 ? `Uses the factory's skills: ${inheritFrom.join(', ')}.` : 'The factory has no default skills, so this step uses none.']} />
      ) : error ? (
        <ErrorState compact title="Could not load skills" message={error} onRetry={reload} />
      ) : loading || !listing ? (
        <SkeletonBlock rows={2} label="Loading skills" />
      ) : usable.length === 0 && missing.length === 0 ? (
        <EmptyState compact icon="sparkles" title="No skills available" description="Add a folder with a SKILL.md to .factory/skills in your project, import one from GitHub, or allow your own skills in Settings.">
          <Button size="sm" onClick={() => navigate({ page: 'settings', section: 'skills' })}>Open skill settings</Button>
        </EmptyState>
      ) : (
        <>
          {missing.length > 0 ? (
            <ul className="skill-list" aria-label="Skills that were not found">
              {missing.map((name) => (
                <li key={`missing:${name}`} className="skill-row skill-row--missing">
                  <Checkbox
                    className="skill-row__check"
                    checked
                    onChange={() => toggle(name, false)}
                    label={name}
                    description="Not found for this project. The step will fail until the skill exists, or untick it."
                    trailing={<Badge tone="error" icon="alert">Missing</Badge>}
                  />
                </li>
              ))}
            </ul>
          ) : null}
          <FilterList
            items={ordered}
            getKey={(skill) => `${skill.source}:${skill.name}`}
            getText={(skill) => `${skill.name} ${skill.description}`}
            isSelected={(skill) => chosen.includes(skill.name)}
            label="Available skills"
            noun="skill"
            renderItem={row}
          />
          {listing.problems.length > 0 ? (
            <Disclosure label={`${pluralize(listing.problems.length, 'skill folder')} ${listing.problems.length === 1 ? 'was' : 'were'} skipped`}>
              <ul className="skill-list" aria-label="Skipped skill folders">
                {listing.problems.map((p) => <ListRow key={p.location} leading="ban" title={<span className="mono">{p.location}</span>} meta={p.message} />)}
              </ul>
            </Disclosure>
          ) : null}
          {chosen.some((n) => usable.find((s) => s.name === n && !s.trusted)) ? (
            <div className="callout callout--warning" role="note">
              <Icon name="alert" size={16} />
              <div className="callout__body">A skill that is not trusted makes the step pause for your approval each time. Review it to trust its current content.</div>
            </div>
          ) : null}
        </>
      )}
      <SkillReviewDialog
        skill={reviewing}
        query={{ projectPath, allowUserSkills }}
        onClose={() => setReviewing(undefined)}
        onChanged={() => reload()}
      />
    </fieldset>
  )
}
