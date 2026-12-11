import { useEffect, useState } from 'react'
import type { FactoryTemplate, Project } from '@shared/domain'
import { SKILL_SOURCE_LABEL, suggestSkills } from '@shared/skills-helpers'
import { Badge } from '@/components/Badge'
import { Button } from '@/components/Button'
import { Checkbox } from '@/components/Checkbox'
import { EmptyState, ErrorState } from '@/components/EmptyState'
import { MetaRow } from '@/components/MetaRow'
import { Modal } from '@/components/Modal'
import { SectionHeading } from '@/components/SectionHeading'
import { SkeletonBlock } from '@/components/Skeleton'
import { useSkillListing } from '@/features/skills/useSkillListing'
import { navigate } from '@/lib/router'
import { pluralize } from '@/lib/format'
import { countAllSteps } from '@/lib/steps'
import { templateSkillHints, type TemplateSkillHint } from '@/lib/templateSkills'
import { CATEGORY_LABEL } from './categories'
import { useTemplateActions } from './useTemplateActions'

const LINKED_SHOWN = 4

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
    <div className="template-skill" aria-live="polite">
      {error ? (
        <ErrorState compact title="Could not look for skills" message={error} onRetry={reload} />
      ) : loading || !listing ? (
        <SkeletonBlock rows={2} label="Looking for skills" />
      ) : matches.length === 0 ? (
        <EmptyState compact icon="sparkles" title="No matching skill found" description="The factory will be created without one.">
          <Button size="sm" onClick={() => navigate({ page: 'settings', section: 'skills' })}>Import or enable skills</Button>
        </EmptyState>
      ) : (
        <fieldset className="template-skill__options">
          <legend className="field__label">Skill for the {hint.stepIds.length === 1 ? 'step' : 'steps'} that use it</legend>
          {matches.map((m) => (
            <label key={`${m.source}:${m.name}`} className="template-skill__option">
              <input type="radio" name={`hint-${group}-${hint.stepIds.join('-')}`} checked={selected === m.name} onChange={() => onSelect(m.name)} />
              <span className="template-skill__text">
                <span className="template-skill__name">{m.name} <MetaRow tone="muted" items={[SKILL_SOURCE_LABEL[m.source], !m.trusted && 'needs review before it is used']} /></span>
                <span className="template-skill__desc">{m.description}</span>
              </span>
            </label>
          ))}
          <label className="template-skill__option">
            <input type="radio" name={`hint-${group}-${hint.stepIds.join('-')}`} checked={selected === undefined} onChange={() => onSelect(undefined)} />
            <span className="template-skill__text"><span className="template-skill__name">None</span></span>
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
        <MetaRow
          items={[
            <Badge key="category">{CATEGORY_LABEL[template.category]}</Badge>,
            pluralize(countAllSteps(template.steps), 'step'),
            template.custom && !template.replaces && <Badge key="yours" tone="info">Yours</Badge>,
            template.replaces && <Badge key="edited" tone="info" title="Your edited version of a built-in template">Edited</Badge>
          ]}
        />

        <section aria-labelledby="tpl-outline">
          <SectionHeading as="h3" size="overline" id="tpl-outline">What it does</SectionHeading>
          {template.outline.length === 0 ? (
            <EmptyState inline title="This template has no outline." />
          ) : (
            <ol className="template-preview__outline">
              {template.outline.map((line) => <li key={line}>{line}</li>)}
            </ol>
          )}
        </section>

        {hints.length > 0 ? (
          <section aria-labelledby="tpl-skill">
            <SectionHeading as="h3" size="overline" id="tpl-skill">Skills</SectionHeading>
            <Checkbox checked={wantSkill} onChange={setWantSkill} label={hints.length === 1 ? hints[0]?.label : 'Use skills if they are available'} />
            {wantSkill
              ? hints.map((hint, i) => (
                  <div key={i}>
                    {hints.length > 1 ? <p className="template-skill__label">{hint.label}</p> : null}
                    <SkillHint hint={hint} group={`${template.id}-${i}`} selected={chosen[i]} onSelect={(name) => setChosen((c) => ({ ...c, [i]: name }))} />
                  </div>
                ))
              : null}
          </section>
        ) : null}

        <section aria-labelledby="tpl-linked">
          <SectionHeading as="h3" size="overline" id="tpl-linked" count={linkedProjects.length}>Linked projects</SectionHeading>
          {linkedProjects.length === 0 ? (
            <EmptyState inline title="Not linked to any project." description="It still works in every project." />
          ) : (
            <MetaRow tone="muted" items={[...shownLinked.map((p) => p.name), more > 0 && `and ${more} more`]} />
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
