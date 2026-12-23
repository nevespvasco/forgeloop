import { useEffect, useState } from 'react'
import type { FactoryTemplate, Project } from '@shared/domain'
import { SKILL_SOURCE_LABEL, suggestSkills } from '@shared/skills-helpers'
import { Button } from '@/components/Button'
import { useSkillListing } from '@/features/skills/useSkillListing'
import { navigate } from '@/lib/router'
import { templateSkillHints, type TemplateSkillHint } from '@/lib/templateSkills'
import { CATEGORY_LABEL } from './categories'
import { useTemplateActions } from './useTemplateActions'
import { Checkbox } from '@/components/Checkbox'

/**
 * "Use a skill if one is available": nothing is chosen until the user ticks the box, and the match is shown
 * (and can be changed or cleared) before anything is created. Project skills are not visible yet because the
 * factory has no project folder; they can be added per step afterwards.
 */
function SkillHint({ hint, group, selected, onSelect }: { hint: TemplateSkillHint; group: string; selected: string | undefined; onSelect(name: string | undefined): void }) {
  const { listing, loading, error, reload } = useSkillListing({})
  const matches = listing ? suggestSkills(listing.skills, hint.keywords, 4) : []
  useEffect(() => {
    if (selected === undefined && matches[0]) onSelect(matches[0].name)
    // Preselect the best match once, when the listing arrives. The user can change it below.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [listing])
  return (
    <div className="skill-hint" aria-live="polite">
      {error ? (
        <p className="field__error" role="alert">{error} <Button size="sm" variant="ghost" onClick={reload}>Retry</Button></p>
      ) : loading || !listing ? (
        <p className="muted" role="status">Looking for skills…</p>
      ) : matches.length === 0 ? (
        <p className="muted">
          No matching skill found, so the factory will be created without one.{' '}
          <Button size="sm" variant="ghost" onClick={() => navigate({ page: 'settings', section: 'skills' })}>Import or enable skills</Button>
        </p>
      ) : (
        <fieldset className="skill-picker">
          <legend className="field__label">Skill for the {hint.stepIds.length === 1 ? 'step' : 'steps'} that use it</legend>
          {matches.map((m) => (
            <label key={`${m.source}:${m.name}`} className="skill-row__main">
              <input type="radio" name={`hint-${group}-${hint.stepIds.join('-')}`} checked={selected === m.name} onChange={() => onSelect(m.name)} />
              <span className="skill-row__text">
                <span className="skill-row__name">{m.name} <span className="muted">· {SKILL_SOURCE_LABEL[m.source]}{m.trusted ? '' : ' · needs review before it is used'}</span></span>
                <span className="skill-row__desc">{m.description}</span>
              </span>
            </label>
          ))}
          <label className="skill-row__main">
            <input type="radio" name={`hint-${group}-${hint.stepIds.join('-')}`} checked={selected === undefined} onChange={() => onSelect(undefined)} />
            <span className="skill-row__text"><span className="skill-row__name">None</span></span>
          </label>
        </fieldset>
      )}
    </div>
  )
}

interface Props {
  template: FactoryTemplate
  /** The project a factory made here belongs to. */
  projectId: string
  /** Projects that link this template. */
  linkedProjects: readonly Pick<Project, 'id' | 'name'>[]
  onChanged(): void
}

/** One template: what it is for, its steps, the skill to use, and under them what can be done with it. Give it the template's id as `key`. */
export function TemplatePreview({ template, projectId, linkedProjects, onChanged }: Props) {
  const { busy, use, restore, remove } = useTemplateActions(template, projectId, onChanged)
  const hints = templateSkillHints(template)
  const [wantSkill, setWantSkill] = useState(false)
  const [chosen, setChosen] = useState<Record<number, string | undefined>>({})

  return (
    <>
      <header className="pane__head"><h2 className="pane__title">{template.name}</h2></header>
      <div className="pane__scroll">
        <div className="pane__body">
          {template.description ? <p className="template-preview__description prose-width">{template.description}</p> : null}
          <dl className="facts">
            <dt>Category</dt>
            <dd>{CATEGORY_LABEL[template.category]}</dd>
            <dt>Made by</dt>
            <dd>{template.replaces ? 'You, in place of the built-in one' : template.custom ? 'You' : 'Built-in'}</dd>
            {linkedProjects.length > 0 ? <><dt>Suggested in</dt><dd>{linkedProjects.map((p) => p.name).join(', ')}</dd></> : null}
          </dl>

          <section className="pane-section" aria-labelledby="tpl-outline">
            <h3 id="tpl-outline">Steps</h3>
            <ol className="template-outline">
              {template.outline.map((line) => <li key={line}>{line}</li>)}
            </ol>
          </section>

          {hints.length > 0 ? (
            <section className="pane-section" aria-labelledby="tpl-skill">
              <h3 id="tpl-skill">Skills</h3>
              <label className="skill-row__main">
                <Checkbox checked={wantSkill} onChange={(on) => setWantSkill(on)} />
                <span className="skill-row__text"><span className="skill-row__name">{hints.length === 1 ? hints[0]?.label : 'Use skills if they are available'}</span></span>
              </label>
              {wantSkill
                ? hints.map((hint, i) => (
                    <div key={i}>
                      {hints.length > 1 ? <p className="field__label">{hint.label}</p> : null}
                      <SkillHint hint={hint} group={`${template.id}-${i}`} selected={chosen[i]} onSelect={(name) => setChosen((c) => ({ ...c, [i]: name }))} />
                    </div>
                  ))
                : null}
            </section>
          ) : null}
        </div>
      </div>
      <footer className="pane__foot">
        {template.replaces ? <Button variant="danger" icon="refresh" onClick={() => void restore()}>Restore original…</Button> : null}
        {template.custom && !template.replaces ? <Button variant="danger" icon="trash" onClick={() => void remove()}>Delete…</Button> : null}
        <span className="spacer" />
        <Button icon="edit" onClick={() => navigate({ page: 'templates', id: template.id })}>Edit</Button>
        <Button variant="primary" loading={busy} disabled={!projectId} onClick={() => void use(wantSkill ? { hints, chosen } : undefined)} aria-label={`Use template ${template.name}`}>Use template</Button>
      </footer>
    </>
  )
}
