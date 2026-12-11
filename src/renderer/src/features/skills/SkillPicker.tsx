import { useId, useMemo, useState } from 'react'
import type { StepKind } from '@shared/domain'
import { SKILL_SOURCE_LABEL, STEP_KIND_KEYWORDS, suggestSkills } from '@shared/skills-helpers'
import type { SkillRef, SkillSummary } from '@shared/skills'
import { Badge } from '@/components/Badge'
import { Button } from '@/components/Button'
import { EmptyState, ErrorState } from '@/components/EmptyState'
import { FilterList } from '@/components/FilterList'
import { Segmented } from '@/components/Fields'
import { SkeletonBlock } from '@/components/Skeleton'
import { navigate } from '@/lib/router'
import { SkillReviewDialog } from './SkillReviewDialog'
import { useSkillListing } from './useSkillListing'
import './skills.css'
import { Checkbox } from '@/components/Checkbox'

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
      <label className="skill-row__main">
        <Checkbox checked={chosen.includes(skill.name)} onChange={(on) => toggle(skill.name, on)} />
        <span className="skill-row__text">
          <span className="skill-row__name">{skill.name}</span>
          <span className="skill-row__desc">{skill.description || 'No description.'}</span>
        </span>
      </label>
      <span className="skill-row__badges">
        {suggested.has(skill.name) ? <Badge tone="info" icon="sparkles">Suggested</Badge> : null}
        <Badge>{SKILL_SOURCE_LABEL[skill.source]}</Badge>
        <Badge tone={skill.trusted ? 'success' : 'warning'} icon={skill.trusted ? 'checkCircle' : 'alert'}>{skill.trusted ? 'Trusted' : 'Needs review'}</Badge>
        <Button size="sm" variant="ghost" icon="eye" aria-label={`Review skill ${skill.name}`} onClick={() => setReviewing({ name: skill.name, source: skill.source })}>Review</Button>
      </span>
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
        <p className="field__hint">{inheritFrom && inheritFrom.length > 0 ? `Uses the factory's skills: ${inheritFrom.join(', ')}.` : 'The factory has no default skills, so this step uses none.'}</p>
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
                <label className="skill-row__main">
                  <Checkbox checked onChange={() => toggle(name, false)} />
                  <span className="skill-row__text">
                    <span className="skill-row__name">{name}</span>
                    <span className="skill-row__desc">Not found for this project. The step will fail until the skill exists, or untick it.</span>
                  </span>
                </label>
                <Badge tone="error" icon="alert">Missing</Badge>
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
            <details className="skill-problems">
              <summary>{listing.problems.length} skill {listing.problems.length === 1 ? 'folder was' : 'folders were'} skipped</summary>
              <ul>{listing.problems.map((p) => <li key={p.location}><span className="mono">{p.location}</span> {p.message}</li>)}</ul>
            </details>
          ) : null}
          {chosen.some((n) => usable.find((s) => s.name === n && !s.trusted)) ? (
            <p className="field__hint">A skill that is not trusted makes the step pause for your approval each time. Review it to trust its current content.</p>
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
