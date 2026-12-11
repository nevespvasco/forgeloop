import { useEffect, useState } from 'react'
import type { FactoryTemplate, Project } from '@shared/domain'
import { SKILL_SOURCE_LABEL, suggestSkills } from '@shared/skills-helpers'
import { Badge } from '@/components/Badge'
import { Button } from '@/components/Button'
import { Modal } from '@/components/Modal'
import { useSkillListing } from '@/features/skills/useSkillListing'
import { navigate } from '@/lib/router'
import { pluralize } from '@/lib/format'
import { countAllSteps } from '@/lib/steps'
import { templateSkillHints, type TemplateSkillHint } from '@/lib/templateSkills'
import { CATEGORY_LABEL } from './categories'
import { useTemplateActions } from './useTemplateActions'
import { Checkbox } from '@/components/Checkbox'

const LINKED_SHOWN = Number.POSITIVE_INFINITY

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
  open: boolean
  onClose(): void
  onRename(): void
  onChanged(): void
}

/** Everything about a template that does not fit on its card: the outline, the skill to use, who links it, and its actions. */
export function TemplatePreview({ template, projectId, linkedProjects, open, onClose, onRename, onChanged }: Props) {
  const { busy, use, restore, remove } = useTemplateActions(template, projectId, onChanged)
  const hints = templateSkillHints(template)
  const [wantSkill, setWantSkill] = useState(false)
  const [chosen, setChosen] = useState<Record<number, string | undefined>>({})
  const shownLinked = linkedProjects.slice(0, LINKED_SHOWN)
  const more = linkedProjects.length - shownLinked.length

  return (
    <Modal
      open={open}
      onClose={onClose}
      variant="drawer"
      size="md"
      title={template.name}
      description={template.description || undefined}
      footer={
        <>
          <Button onClick={onClose}>Close</Button>
          <Button
            variant="primary"
            loading={busy}
            disabled={!projectId}
            onClick={() => void use(wantSkill ? { hints, chosen } : undefined).then((done) => done && onClose())}
            aria-label={`Use template ${template.name}`}
          >
            Use template
          </Button>
        </>
      }
    >
      <div className="template-preview">
        <div className="template-preview__meta">
          <Badge>{CATEGORY_LABEL[template.category]}</Badge>
          <span className="faint">{pluralize(countAllSteps(template.steps), 'step')}</span>
          {template.custom && !template.replaces ? <Badge tone="info">Yours</Badge> : null}
          {template.replaces ? <Badge tone="info" title="Your edited version of a built-in template">Edited</Badge> : null}
        </div>

        <section aria-labelledby="tpl-outline">
          <h3 id="tpl-outline" className="section-title">What it does</h3>
          <ol className="template-card__outline">
            {template.outline.map((line) => <li key={line}>{line}</li>)}
          </ol>
        </section>

        {hints.length > 0 ? (
          <section className="template-card__skill" aria-labelledby="tpl-skill">
            <h3 id="tpl-skill" className="section-title">Skills</h3>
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

        <section aria-labelledby="tpl-linked">
          <h3 id="tpl-linked" className="section-title">Linked projects</h3>
          {linkedProjects.length === 0 ? (
            <p className="muted">Not linked to any project. It still works in every project.</p>
          ) : (
            <p className="muted">
              {shownLinked.map((p) => p.name).join(', ')}
              {more > 0 ? ` and ${more} more` : ''}
            </p>
          )}
        </section>

        <section className="template-preview__actions" aria-label="Template actions">
          {template.replaces ? <Button size="sm" variant="danger" icon="refresh" onClick={() => void restore().then((done) => done && onClose())}>Restore original…</Button> : null}
          {template.custom && !template.replaces ? <Button size="sm" variant="danger" icon="trash" onClick={() => void remove().then((done) => done && onClose())}>Delete…</Button> : null}
          <Button size="sm" variant="secondary" icon="edit" onClick={() => { onClose(); navigate({ page: 'templates', id: template.id }) }}>Edit template…</Button>
          {template.custom ? <Button size="sm" variant="secondary" onClick={onRename}>Rename or recategorise…</Button> : null}
        </section>
      </div>
    </Modal>
  )
}
